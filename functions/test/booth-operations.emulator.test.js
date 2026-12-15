import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';
import {createPaymentReversalRequest, festivalDesk, listVisibleMembers, setFestivalBoothManager, deleteOwnProfile} from '../bank/index.js';
import {archiveTicket} from '../bank/ticket-archive.js';

test('담당 해제 시 해당 부스의 재인증 요청만 폐기한다', async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid='challenge-rep', boothId='challenge-booth';
  await db.doc('users/challenge-admin').set({role:'admin1',status:'active'});
  const rep=db.doc('users/'+uid);
  await rep.set({uid,role:'booth_rep',status:'active',boothChallenge:{boothId},boothSession:{boothId:'other'}});
  await db.doc('info/booths/items/'+boothId).set({managerUids:[uid]});
  await call(setFestivalBoothManager,'challenge-admin',{boothId,uid,assigned:false});
  const after=await rep.get();
  assert.equal(after.get('boothChallenge'),undefined);
  assert.equal(after.get('boothSession.boothId'),'other');
});

const call=(fn,uid,data={})=>fn.run({auth:{uid,token:{email_verified:true,auth_time:Math.floor(Date.now()/1000)}},data});
test('refund inbox, 15-sale pages, manager visibility and terminal archive',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const db=getFirestore(),rtdb=getDatabase(),batch=db.batch(),boothId='ops-booth';
  t.after(()=>rtdb.goOffline());
  for (const role of ['member','admin1','admin2','field_admin','admin3','booth_rep']) batch.set(db.doc('users/ops-'+role),{
    uid:'ops-'+role,name:'ops-'+role,role,status:'active',studentId:'2101',balance:0,
    ...(role==='booth_rep' ? {boothSession:{boothId,authTime:123}} : {})});
  batch.set(db.doc('users/ops-shop'),{role:'settlement',systemMerchant:true,balance:1000,settlementBoothId:boothId});
  batch.set(db.doc('info/booths/items/'+boothId),{name:'부스',merchantUid:'ops-shop',managerUids:['ops-booth_rep']});
  const ledger=db.collection('bank/ledger/transactions');
  for(let i=0;i<20;i++) batch.set(ledger.doc('ops-sale-'+i),{type:'payment',amount:10,payerUid:'ops-member',
    boothUid:'ops-shop',participantUids:['ops-member','ops-shop'],createdAt:new Date(1000+i)});
  await batch.commit();
  const desk=(action,extra={})=>festivalDesk.run({auth:{uid:'ops-booth_rep',token:{email_verified:true,auth_time:123}},data:{action,boothId,...extra}});
  await assert.rejects(desk('rest',{minutes:1441}),{code:'invalid-argument'});
  await assert.rejects(call(festivalDesk,'ops-member',{boothId,action:'rest',minutes:7}),{code:'permission-denied'});
  const started=Date.now();
  await desk('rest',{minutes:7});
  const boothRef=db.doc('info/booths/items/'+boothId);
  assert.ok((await boothRef.get()).get('breakUntil')>=started+420000);
  await desk('rest',{minutes:0});
  assert.ok((await boothRef.get()).get('breakUntil')<=Date.now());
  for (const [actor,expected] of [['admin1',4],['field_admin',3],['admin2',3],['admin3',1]]) {
    const {members}=await call(listVisibleMembers,'ops-'+actor);
    assert.ok(!members.some(x=>x.role==='field_admin'));
    if (actor==='admin3') assert.ok(!members.some(x=>['admin1','admin2'].includes(x.role)));
    assert.equal(members.filter(x=>x.name.startsWith('ops-')&&['admin1','admin2','admin3'].includes(x.role)).length,expected);
  }
  await assert.rejects(call(listVisibleMembers,'ops-member'),{code:'permission-denied'});
  await assert.rejects(call(setFestivalBoothManager,'ops-field_admin',{boothId,uid:'ops-booth_rep',assigned:false}),{code:'permission-denied'});
  const page=await desk('sales');
  assert.equal(page.count,20);assert.equal(page.rows.length,15);
  assert.deepEqual(page.rows.map(r=>r.id),Array.from({length:15},(_,i)=>'ops-sale-'+(19-i)));
  assert.equal((await desk('sales',{after:page.next})).rows.length,5);
  await call(createPaymentReversalRequest,'ops-member',{transactionId:'ops-sale-1',kind:'cancellation'});
  assert.ok((await db.doc('info/booths/items/'+boothId+'/staff/refunds').get()).exists);
  const inbox=await desk('refundInbox');
  assert.equal(inbox.rows[0].studentId,'2101');assert.equal(inbox.rows[0].name,undefined);
  assert.equal((await desk('refund',{saleId:'ops-sale-1'})).status,'refunded');
  assert.equal((await desk('refund',{saleId:'ops-sale-1'})).status,'already_refunded');
  assert.equal((await desk('refundInbox')).rows.length,0);
  assert.equal((await db.doc('users/ops-member').get()).get('balance'),10);
  assert.equal((await ledger.where('originalTransactionId','==','ops-sale-1').get()).docs[0].get('type'),'cancellation');
  const ticket=db.doc('reservation/ops-booth/tickets/example');
  await ticket.set({uid:'ops-member',number:1,status:'picked_up'});
  const snapshot=await ticket.get();
  await archiveTicket(snapshot);
  assert.ok((await ticket.get()).exists);
  await archiveTicket(snapshot,Date.now()+660000);
  assert.equal((await ticket.get()).exists,false);
  assert.ok((await rtdb.ref('audit/reservations/finished/ops-booth/example').get()).exists());
});

test('withdrawal prompts for the exact balance without deleting an account or leaving it locked',async()=>{
  const db=getFirestore(),uid='withdraw-confirm',user=db.doc('users/'+uid);
  const start={confirmationFlow:true};
  await user.set({uid,name:'테스트',role:'member',status:'active',balance:100});
  const submit=data=>call(deleteOwnProfile,uid,{...start,...data});
  const forfeits=()=>db.collection('bank/ledger/transactions').where('uid','==',uid).get();
  await assert.rejects(call(deleteOwnProfile,uid),e=>e.code==='failed-precondition' && e.details.balance===100);
  assert.deepEqual(await submit(),{state:'confirm_balance',balance:100});
  assert.equal((await user.get()).get('withdrawalId'),undefined);
  assert.deepEqual(await submit({confirmedBalance:100,forfeitBalance:false}),{state:'confirm_balance',balance:100});
  await user.update({balance:120});
  assert.deepEqual(await submit({confirmedBalance:100,forfeitBalance:true}),{state:'confirm_balance',balance:120});
  assert.equal((await forfeits()).size,0);
  const consent={...start,confirmedBalance:120,forfeitBalance:true};
  await assert.rejects(deleteOwnProfile.run({auth:{uid,token:{email_verified:true,auth_time:1}},data:consent}),{code:'failed-precondition'});
  assert.equal((await user.get()).get('balance'),120);
  assert.equal((await submit(consent)).state,'deleted');
  assert.equal((await submit(consent)).state,'already_deleted');
  const ledger=await forfeits();
  assert.equal(ledger.size,1);
  assert.equal(ledger.docs[0].get('type'),'balance_forfeiture');
  assert.equal(ledger.docs[0].get('amount'),-120);
  assert.equal((await user.get()).exists,false);
});

test('paid council checkout in callback gap is refunded before exact forfeiture consent',async()=>{
  const db=getFirestore(),batch=db.batch(),uid='ops-withdraw',id='ops-ticket',saleId='ops-council-sale';
  batch.set(db.doc('users/'+uid),{role:'member',status:'active',balance:7,uid,name:'테스트'});
  batch.set(db.doc('users/reservation-system'),{role:'settlement',systemMerchant:true,status:'active',balance:500});
  batch.set(db.doc('reservation/council/tickets/'+id),{customerUid:uid,currentStatus:'payment_pending',paymentCheckoutId:id});
  batch.set(db.doc('bank/checkout/reservationCheckouts/'+id),{status:'paid',transactionId:saleId,callbackState:'pending'});
  batch.set(db.doc('bank/ledger/transactions/'+saleId),{type:'reservation_payment',payerUid:uid,boothUid:'reservation-system',amount:40});
  await batch.commit();
  assert.deepEqual(await call(deleteOwnProfile,uid,{confirmationFlow:true}),{state:'confirm_balance',balance:47});
  assert.equal((await db.doc('users/'+uid).get()).get('withdrawalId'),undefined);
  await assert.rejects(call(deleteOwnProfile,uid),e=>e.details.balance===47);
  await assert.rejects(call(deleteOwnProfile,uid,{forfeitBalance:true,confirmedBalance:7}),e=>e.details.balance===47);
  assert.equal((await db.doc('users/reservation-system').get()).get('balance'),460);
  assert.equal((await db.doc('reservation/council/tickets/'+id).get()).get('currentStatus'),'cancelled');
  await call(deleteOwnProfile,uid,{forfeitBalance:true,confirmedBalance:47});
  assert.equal((await db.doc('users/'+uid).get()).exists,false);
});

test('missed pickup refunds require committed withdrawal both before and after archive',async t=>{
  getDatabase().goOnline();
  t.after(()=>getDatabase().goOffline());
  const db=getFirestore(), uid='missed-customer', shop='missed-shop', booth='missed-booth';
  const batch=db.batch(), ledger=db.collection('bank/ledger/transactions');
  batch.set(db.doc('users/'+uid),{uid,name:'테스트',role:'member',status:'active',balance:10});
  batch.set(db.doc('users/'+shop),{systemMerchant:true,status:'active',role:'settlement',balance:200});
  batch.set(db.doc('users/missed-admin'),{role:'admin1',status:'active'});
  batch.set(db.doc('info/booths/items/'+booth),{name:'테스트',merchantUid:shop});
  const ticket=db.doc('reservation/'+booth+'/tickets/missed-row');
  batch.set(ticket,{status:'no_show',uid,source:'onsite',number:1});
  for(const id of ['missed-a','missed-b']){
    batch.set(db.doc('bank/checkout/orders/'+id),{status:'paid',festivalBoothId:booth,waitRowId:ticket.id,
      payerUid:uid,amount:25,transactionId:id});
    batch.set(ledger.doc(id),{type:'payment',orderId:id,amount:25,payerUid:uid,boothUid:shop,participantUids:[uid,shop]});
  }
  const council=db.doc('reservation/council/tickets/missed-council');
  batch.set(council,{currentStatus:'no_show',customerUid:uid,paymentTransactionId:'missed-c-sale',paymentStatus:'paid'});
  batch.set(ledger.doc('missed-c-sale'),{type:'reservation_payment',reservationId:council.id,payerUid:uid,boothUid:shop,amount:30});
  await batch.commit();
  const ordinary=()=>call(createPaymentReversalRequest,uid,{transactionId:'missed-a',kind:'refund'});
  const staff=()=>call(festivalDesk,'missed-admin',{action:'refund',boothId:booth,saleId:'missed-b'});
  for(const archived of [false,true]){
    if(archived) await archiveTicket(await ticket.get(),Date.now()+660000);
    await assert.rejects(ordinary(),{code:'failed-precondition'});
    await assert.rejects(staff(),{code:'failed-precondition'});
    await assert.rejects(call(deleteOwnProfile,uid),e=>e.details?.balance===90);
    assert.equal((await db.doc('users/'+uid).get()).get('balance'),10);
    assert.equal((await db.doc('users/'+shop).get()).get('balance'),200);
  }
  await call(deleteOwnProfile,uid,{forfeitBalance:true,confirmedBalance:90});
  assert.equal((await db.doc('users/'+shop).get()).get('balance'),120);
  assert.equal((await db.doc('users/'+uid).get()).exists,false);
  assert.equal((await council.get()).get('currentStatus'),'cancelled');
  assert.equal((await ledger.where('payerUid','==',uid).get()).docs.filter(d=>d.get('type')==='refund').length,3);
});

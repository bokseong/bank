import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';
import {createPaymentReversalRequest, festivalDesk, listVisibleMembers, setFestivalBoothManager, deleteOwnProfile} from '../bank/index.js';
import {archiveTicket} from '../bank/ticket-archive.js';

const call=(fn,uid,data={})=>fn.run({auth:{uid,token:{auth_time:Math.floor(Date.now()/1000)}},data});
test('refund inbox, 15-sale pages, manager visibility and terminal archive',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const db=getFirestore(),rtdb=getDatabase(),batch=db.batch(),boothId='ops-booth';
  t.after(()=>rtdb.goOffline());
  for (const role of ['member','admin1','field_admin','admin3','booth_rep']) batch.set(db.doc('users/ops-'+role),{
    uid:'ops-'+role,name:'ops-'+role,role,status:'active',studentId:'2101',balance:0,
    ...(role==='booth_rep' ? {boothSession:{boothId,authTime:123}} : {})});
  batch.set(db.doc('users/ops-shop'),{role:'settlement',systemMerchant:true,balance:1000,settlementBoothId:boothId});
  batch.set(db.doc('info/booths/items/'+boothId),{name:'부스',merchantUid:'ops-shop',managerUids:['ops-booth_rep']});
  const ledger=db.collection('bank/ledger/transactions');
  for(let i=0;i<20;i++) batch.set(ledger.doc('ops-sale-'+i),{type:'payment',amount:10,payerUid:'ops-member',
    boothUid:'ops-shop',participantUids:['ops-member','ops-shop'],createdAt:new Date(1000+i)});
  await batch.commit();
  const desk=(action,extra={})=>festivalDesk.run({auth:{uid:'ops-booth_rep',token:{auth_time:123}},data:{action,boothId,...extra}});
  for (const [actor,expected] of [['admin1',3],['field_admin',2],['admin3',1]]) {
    const {members}=await call(listVisibleMembers,'ops-'+actor);
    assert.equal(members.filter(x=>x.name.startsWith('ops-')&&['admin1','field_admin','admin3'].includes(x.role)).length,expected);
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

test('paid council checkout in callback gap is refunded before exact forfeiture consent',async()=>{
  const db=getFirestore(),batch=db.batch(),uid='ops-withdraw',id='ops-ticket',saleId='ops-council-sale';
  batch.set(db.doc('users/'+uid),{role:'member',status:'active',balance:7,uid,name:'테스트'});
  batch.set(db.doc('users/reservation-system'),{role:'settlement',systemMerchant:true,status:'active',balance:500});
  batch.set(db.doc('reservation/council/tickets/'+id),{customerUid:uid,currentStatus:'payment_pending',paymentCheckoutId:id});
  batch.set(db.doc('bank/checkout/reservationCheckouts/'+id),{status:'paid',transactionId:saleId,callbackState:'pending'});
  batch.set(db.doc('bank/ledger/transactions/'+saleId),{type:'reservation_payment',payerUid:uid,boothUid:'reservation-system',amount:40});
  await batch.commit();
  await assert.rejects(call(deleteOwnProfile,uid),e=>e.details.balance===47);
  await assert.rejects(call(deleteOwnProfile,uid,{forfeitBalance:true,confirmedBalance:7}),e=>e.details.balance===47);
  assert.equal((await db.doc('users/reservation-system').get()).get('balance'),460);
  assert.equal((await db.doc('reservation/council/tickets/'+id).get()).get('currentStatus'),'cancelled');
  await call(deleteOwnProfile,uid,{forfeitBalance:true,confirmedBalance:47});
  assert.equal((await db.doc('users/'+uid).get()).exists,false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import webpush from 'web-push';
import * as bank from '../bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
for (const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_DATABASE_EMULATOR_HOST'])
  assert.match(process.env[key] || '',/^(localhost|127\.0\.0\.1):/);
const db=getFirestore(), doc=path=>db.doc(path), user=uid=>doc('users/'+uid);
const call=(fn,uid,data={})=>fn.run({auth:{uid,token:{email_verified:true,auth_time:Math.floor(Date.now()/1000),collector:uid==='fix-checker'}},data});
const seed=(uid,role='member',balance=0)=>user(uid).set({uid,role,balance,name:'Demo',status:'active'});
const site=()=>doc('info/site').set({autoTopupEnabled:true,systemOpen:true,paymentsEnabled:true,reservationsEnabled:true});

test('same-name products keep distinct stock through edits, checkout, merged tickets and refunds',async()=>{
  const boothId='fix-catalog', buyer='fix-buyer', admin='fix-seller';
  const booth=doc('info/booths/items/'+boothId);
  await Promise.all([site(),seed(buyer,'member',1000),seed(admin,'admin1')]);
  const info={id:boothId,name:'Test',roomId:'c2-7',floor:3,visible:true};
  const items=['apple','orange'].map(description=>({name:'juice',price:100,description}));
  await booth.set({...info,products:items});
  const desk=(action,fields={})=>call(bank.festivalDesk,admin,{action,boothId,...fields});
  const catalog=async()=> (await desk('products')).products;
  const [a,b]=await catalog();
  assert.ok(a.productId && b.productId && a.productId!==b.productId);
  const line=(product,index)=>({...product,index,quantity:1});
  const make=async product=>(await desk('order',{items:[line(product,product===a?0:1)]})).orderId;
  const pay=orderId=>call(bank.processOrderPayment,buyer,{orderId});
  const first=await make(a), second=await make(b);
  assert.deepEqual((await booth.get()).get('products'),items);
  assert.equal((await doc('bank/checkout/orders/'+first).get()).get('items')[0].productId,a.productId);
  const reservation=await call(bank.festivalDesk,buyer,{action:'reserve',boothId,operationId:'fix-book',items:[line(b,1)]});
  await desk('stock',{...line(b,1),soldOut:true});
  await call(bank.saveFestivalBooth,admin,{...info,description:'edit',products:[b,a]});
  assert.deepEqual((await catalog()).map(p=>p.soldOut),[true,false]);
  await assert.rejects(desk('stock',{...line(b,1),soldOut:false}),{code:'failed-precondition'});
  for (const order of [second,reservation.orderId]) await assert.rejects(pay(order),{code:'failed-precondition'});
  assert.equal((await user(buyer).get()).get('balance'),1000);
  const sale=await pay(first);
  await desk('stock',{...line(b,0),soldOut:false});
  await pay(second);
  const ticket=doc('reservation/'+boothId+'/tickets/'+sale.reservationId);
  assert.deepEqual((await ticket.get()).get('items').map(p=>p.productId),[a.productId,b.productId]);
  await desk('refund',{saleId:sale.transactionId});
  assert.deepEqual((await ticket.get()).get('items').map(p=>p.productId),[b.productId]);
  assert.equal((await user(buyer).get()).get('balance'),900);
});

test('council staff can top up personally, suspended and ineligible accounts require review',async()=>{
  const checker='fix-checker';
  await Promise.all([site(),seed(checker,'deposit_checker')]);
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  await doc('bank/topup/collectorDevices/fix-device').set({uid:checker,status:'active',allowedPackages:['bank.test'],
    publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  for (const [role,total] of [['support',14000],['council',16000],['field_admin',17000]]) {
    const uid='personal-topup-'+role;
    await seed(uid,role);
    const cart={packageQuantities:{1000:total/1000}};
    await assert.rejects(call(bank.createTopUpOrderV2,uid,{...cart,uid:checker}),{code:'invalid-argument'});
    const order=await call(bank.createTopUpOrderV2,uid,cart);
    const event={deviceId:'fix-device',notificationKey:uid,sourcePackage:'bank.test',receivedAt:Date.now(),
      amount:order.transferAmount,senderName:'',nonce:uid};
    event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
    const send=()=>call(bank.ingestDepositNotificationV2,checker,{event});
    const paid=await send();
    assert.equal(paid.state,'paid',paid.reason);
    assert.equal((await send()).state,'duplicate');
    assert.equal((await user(uid).get()).get('balance'),total);
    await assert.rejects(call(bank.listPendingTopUpOrdersV2,uid),{code:'permission-denied'});
  }
  for (const [reason,change,total] of [['account_suspended',{status:'suspended'},20000],['role_changed',{role:'admin1'},19000]]) {
    const uid='fix-'+reason;
    await seed(uid);
    const order=await call(bank.createTopUpOrderV2,uid,{packageQuantities:{1000:total/1000}});
    await user(uid).update(change);
    const event={deviceId:'fix-device',notificationKey:reason,sourcePackage:'bank.test',receivedAt:Date.now(),
      amount:order.transferAmount,senderName:'',nonce:'fix-'+reason};
    event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
    const send=()=>call(bank.ingestDepositNotificationV2,checker,{event});
    const result=await send();
    assert.equal(result.state,'review_required');
    assert.equal(result.reason,reason);
    assert.equal((await send()).state,'duplicate');
    const eventId=(await doc('bank/topup/topUpOrders/'+order.orderId).get()).get('collectorReviewId');
    assert.equal(eventId,result.eventId);
    assert.equal((await doc('bank/topup/depositEvents/'+eventId).get()).get('reason'),reason);
    const blocked=async()=> (await call(bank.listPendingTopUpOrdersV2,checker)).reviews.find(r=>r.id===eventId).order.accountBlocked;
    assert.equal(await blocked(),true);
    const confirm=()=>call(bank.resolveTopUpReviewV2,checker,{eventId,decision:'confirm'});
    await assert.rejects(confirm(),{code:'failed-precondition'});
    assert.equal((await user(uid).get()).get('balance'),0);
    await user(uid).update({status:'active',role:'member'});
    assert.equal(await blocked(),false);
    await confirm(); await confirm();
    assert.equal((await user(uid).get()).get('balance'),total);
  }
});

test('withdrawal removes only the departing representative, hands off the queue and alerts admins once',async t=>{
  const rep='fix-rep',other='fix-other',admin='departure-admin',second='departure-admin2', muted='departure-muted';
  await Promise.all([site(),seed(rep,'booth_rep',10),seed(other,'booth_rep'),seed(admin,'admin1'),seed(second,'admin2'),seed(muted,'admin1')]);
  const booth=doc('info/booths/items/fix-managed');
  await booth.set({name:'Test booth',managerUids:[rep,other],merchantUid:'unchanged'});
  const queue=uid=>doc('bank/topup/topUpOrderQueues/'+uid);
  for (const [i,uid] of [rep,other].entries()) {
    await queue(uid).set({uid,status:'waiting',sequence:i+1,expiresAt:new Date(Date.now()+600000),requestedPoints:18000});
  }
  const before=await queue(rep).get();
  const notices=db.collection('reservation/_alerts/boothDepartures');
  await assert.rejects(call(bank.deleteOwnProfile,rep),{code:'failed-precondition'});
  assert.deepEqual((await booth.get()).get('managerUids'),[rep,other]);
  assert.equal((await queue(rep).get()).get('status'),'waiting');
  const r=await call(bank.deleteOwnProfile,rep,{confirmedBalance:10,forfeitBalance:true});
  assert.equal(r.state,'deleted');
  assert.deepEqual((await booth.get()).get('managerUids'),[other]);
  assert.equal((await booth.get()).get('merchantUid'),'unchanged');
  const after=await queue(rep).get();
  assert.equal(after.get('status'),'cancelled');
  await bank.topupQueueChanged.run({params:{kind:'topUpOrderQueues'},data:{before,after}});
  assert.ok((await queue(other).get()).get('offeredAt'));
  const notice=(await notices.get()).docs.find(n=>n.get('booths')[0]?.name==='Test booth');
  assert.equal(notice.get('booths')[0].remaining,1);
  const sent=[], original=webpush.sendNotification;
  webpush.sendNotification=async (_,payload)=>sent.push(JSON.parse(payload));
  t.after(()=>{webpush.sendNotification=original});
  for (const uid of [admin,second,muted]) {
    await doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:uid!==muted});
    await doc('reservation/_alerts/waitPushDevices/'+uid).set({uid,subscription:{}});
  }
  for(let i=0;i<2;i++) await bank.notifyBoothDeparture.run({data:notice});
  const messages=async uid=>(await doc('reservation/_alerts/inboxes/'+uid).get()).get('items') || [];
  assert.equal((await messages(admin)).length,1);
  assert.equal((await messages(muted)).length,1);
  assert.equal((await messages(second)).length,0);
  assert.deepEqual(sent.filter(s=>[admin,second,muted].includes(s.uid)).map(s=>s.uid),[admin]);
  assert.equal(sent.find(s=>s.uid===admin).boothDeparture,true);
});

test('teacher can only return to member and suspension is still available',async()=>{
  const uid='fix-teacher',editor='fix-editor';
  await seed(uid); await seed(editor,'admin1');
  const edit=(role,status='active')=>call(bank.updateUserAccess,editor,{uid,role,status});
  await edit('teacher');
  for(const role of ['admin1','admin2','admin3','booth_rep','deposit_checker']) {
    await assert.rejects(edit(role),{code:'failed-precondition'});
  }
  await edit('teacher','suspended');
  assert.equal((await user('t-'+uid).get()).get('status'),'suspended');
  await edit('teacher');
  assert.equal((await user('t-'+uid).get()).get('status'),'active');
  // 스스로 교사라고 가입한 계정은 회원으로 되돌린다. 학번이 없으므로 uid 경로로 옮긴다.
  await edit('member');
  const back=(await user(uid).get()).data();
  assert.equal(back.role,'member'); assert.equal(back.isTeacher,false);
  assert.equal((await user('t-'+uid).get()).exists,false);
  assert.equal((await doc('users/_directory/profileIds/'+uid).get()).get('profileId'),uid);
});

test('admin1 releases a student number taken by another account',async()=>{
  const editor='fix-release-admin', squatter='fix-squatter', owner='fix-owner', number='8765';
  await seed(editor,'admin1'); await seed('fix-release-a2','admin2');
  const signup=(uid,studentId)=>bank.provisionUserProfile.run({auth:{uid,token:{email_verified:true}},data:{name:'학생',studentId,termsAccepted:true,privacyAccepted:true}});
  await signup(squatter,number);
  await user(number).update({balance:700});
  await assert.rejects(signup(owner,number),{code:'already-exists'});
  const release=(uid,data)=>call(bank.releaseStudentId,uid,data);
  await assert.rejects(release(squatter,{uid:owner,studentId:number}),{code:'permission-denied'});
  await assert.rejects(release('fix-release-a2',{uid:squatter,studentId:number}),{code:'permission-denied'});
  await assert.rejects(release(editor,{uid:squatter,studentId:'1111'}),{code:'failed-precondition'});
  await assert.rejects(release(editor,{uid:editor,studentId:number}),{code:'invalid-argument'});
  await release(editor,{uid:squatter,studentId:number});
  const moved=(await user(squatter).get()).data();
  assert.equal(moved.studentId,''); assert.equal(moved.status,'suspended');
  assert.equal(moved.balance,700); assert.equal(moved.releasedStudentId,number);
  assert.equal((await user(number).get()).exists,false);
  assert.equal((await doc('users/_directory/studentIds/'+number).get()).exists,false);
  await signup(owner,number);
  assert.equal((await user(number).get()).get('uid'),owner);
  await assert.rejects(release(editor,{uid:squatter,studentId:number}),{code:'failed-precondition'});  // 다른 테스트가 학번 레지스트리 개수를 세므로 남기지 않는다.
  await Promise.all([user(number).delete(),doc('users/_directory/studentIds/'+number).delete()]);
});

test('bulk roles preserve suspension, move profiles and detach shared booths atomically',async()=>{
  const editor='bulk-editor', a='bulk-a', b='bulk-b', blocked='bulk-protected';
  await seed(editor,'admin1');
  await seed(a,'booth_rep',1234);
  await seed(b,'booth_rep');
  await seed(blocked);
  await user(blocked).update({rootProtected:true});
  await user(b).update({status:'suspended'});
  const booth=doc('info/booths/items/bulk-shared');
  await booth.set({managerUids:[a,b,editor]});
  const targets=[{uid:a,role:'booth_rep',status:'active'},{uid:b,role:'booth_rep',status:'suspended'}];
  const change=(list,actor=editor)=>call(bank.updateUserAccess,actor,{targets:list,role:'admin1'});
  await assert.rejects(change(targets,a),{code:'permission-denied'});
  await assert.rejects(change([...targets,targets[0]]),{code:'invalid-argument'});
  await assert.rejects(change([...targets,{uid:blocked,role:'member',status:'active'}]),{code:'permission-denied'});
  await assert.rejects(change([targets[0],{...targets[1],status:'active'}]),{code:'failed-precondition'});
  assert.equal((await user(a).get()).get('role'),'booth_rep');
  assert.deepEqual((await booth.get()).get('managerUids'),[a,b,editor]);
  assert.equal((await change(targets)).changes.length,2);
  assert.deepEqual((await booth.get()).get('managerUids'),[editor]);
  for(const {uid,status} of targets){
    const moved=await user('admin1-'+uid).get();
    assert.equal(moved.get('status'),status);
    assert.equal(moved.get('updatedBy'),editor);
    assert.equal(moved.get('balance'),uid===a?1234:0);
    assert.equal((await doc('reservation/council/bankAccess/'+uid).get()).get('unifiedAdmin'),uid===a);
  }
  await assert.rejects(change(targets),{code:'failed-precondition'});
  await assert.rejects(call(bank.updateUserAccess,editor,{
    uid:a,role:'booth_rep',status:'suspended',expectedStatus:'active'
  }),{code:'failed-precondition'});
  assert.equal((await user('admin1-'+a).get()).get('status'),'active');
});

test('one role request handles 50 users and rejects oversized selections',async()=>{
  const editor='bulk-admin-50';
  await seed(editor,'admin1');
  const targets=Array.from({length:51},(_,i)=>({uid:'bulk-member-'+i,role:'member',status:'active'}));
  await Promise.all(targets.map(t=>seed(t.uid)));
  const change=targets=>call(bank.updateUserAccess,editor,{targets,role:'admin2'});
  await assert.rejects(change(targets),{code:'invalid-argument'});
  const selected=targets.slice(0,50);
  const result=await change(selected);
  assert.equal(result.changes.length,50);
  const docs=await db.getAll(...selected.map(t=>user('support-'+t.uid)));
  assert.ok(docs.every(snapshot=>snapshot.get('role')==='support'));
  assert.equal((await user(targets[50].uid).get()).get('role'),'member');
  const asRole = role => selected.map(t=>({...t,role}));
  await call(bank.updateUserAccess,editor,{targets:asRole('admin2'),role:'booth_rep'});
  const booth=doc('info/booths/items/bulk-groups');
  await booth.set({managerUids:[selected[0].uid,selected[49].uid,editor]});
  await call(bank.updateUserAccess,editor,{targets:asRole('booth_rep'),role:'member'});
  assert.deepEqual((await booth.get()).get('managerUids'),[editor]);
});

test('batch assignment checks every representative and only clears the detached session',async()=>{
  const admin='batch-assignment-admin', a='assign-a', b='assign-b', member='assign-other';
  await seed(admin,'admin1'); await seed(a,'booth_rep'); await seed(b,'booth_rep'); await seed(member);
  const boothId='assign-existing', booth=doc('info/booths/items/'+boothId);
  await booth.set({managerUids:[]});
  const change=(uids,assigned=true,id=boothId,actor=admin)=>call(bank.setFestivalBoothManager,actor,{uids,assigned,boothId:id});
  await assert.rejects(change([a,member]),{code:'failed-precondition'});
  await assert.rejects(change([a],true,'council-donate'),{code:'permission-denied'});
  await assert.rejects(change([a],true,boothId,b),{code:'permission-denied'});
  await assert.rejects(change([a,a]),{code:'invalid-argument'});
  assert.deepEqual((await booth.get()).get('managerUids'),[]);
  assert.deepEqual((await change([a,b])).managerUids,[a,b]);
  await assert.rejects(change([a,b]),{code:'failed-precondition'});
  await user(a).update({boothSession:{boothId}});
  await user(b).update({boothSession:{boothId:'elsewhere'}});
  assert.deepEqual((await change([a,b],false)).managerUids,[]);
  assert.equal((await user(a).get()).get('boothSession'),undefined);
  assert.equal((await user(b).get()).get('boothSession.boothId'),'elsewhere');
});

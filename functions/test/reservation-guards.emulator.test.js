import { verifiedUser } from './verified-user.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getReservationCheckout,festivalDesk} from '../bank/index.js';
import {staffAction} from '../reservation/index.js';
import {archiveTicket} from '../bank/ticket-archive.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
const db=getFirestore();
const call=(fn,uid,data)=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});

test('paid council receipts remain readable after closing, including refund status',async()=>{
  const uid='receipt-owner',id='receipt-checkout';
  await db.doc('users/'+uid).set({uid,role:'member',status:'active',balance:0});
  await db.doc('bank/checkout/reservationCheckouts/'+id).set({bookingUid:uid,payerUid:uid,
    status:'paid',amount:3000,expiresAt:Timestamp.fromMillis(1000),transactionId:id});
  const read=async()=>(await call(getReservationCheckout,uid,{checkoutId:id})).checkout;
  assert.equal((await read()).status,'paid');
  for(const status of ['processing','approved']){
    await db.doc('bank/ledger/cancellationRequests/'+id).set({status,payerUid:uid});
    assert.equal((await read()).refundStatus,status);
  }
  assert.equal((await db.doc('users/'+uid).get()).get('balance'),0);
});

test('pickup and list windows match the school setting for both kinds of booth',async t=>{
  const uid='guard-operator',event=db.doc('reservation/council/settings/event'),prior=await event.get();
  const booth='guard-booth';
  await db.doc('users/'+uid).set({role:'admin1',status:'active',uid});
  await db.doc('info/booths/items/'+booth).set({name:'test'});
  t.after(async()=>{if(prior.exists)await event.set(prior.data());else await event.delete();});
  const queue=boothId=>call(festivalDesk,uid,{action:'queue',boothId});
  const ticket=(place,id)=>db.doc('reservation/'+place+'/tickets/'+id);
  async function setup(place,age,id) {
    const missedAt=Timestamp.fromMillis(Date.now()-age*1000);
    await ticket(place,id).set(place==='council'
      ?{currentStatus:'no_show',missedAt,reservationNo:id,queueOrder:99}
      :{status:'no_show',number:99,missedAt,handledAt:missedAt,source:'onsite',free:true});
  }
  const pickup=(place,id)=>place==='council'
    ? call(staffAction,uid,{action:'pickup',reservationId:id,operationId:randomUUID()})
    : call(festivalDesk,uid,{boothId:place,action:'advance',rowId:id,next:'picked_up'});
  for(const place of [booth,'council']){
    await event.set({noShowGraceSeconds:120,noShowListSeconds:180});
    const id='late-guard-'+place;
    await setup(place,70,id);
    const result=await queue(place);
    assert.equal(result.noShowGraceSeconds,120);
    assert.ok(result.rows.some(r=>r.id===id));
    await pickup(place,id);
    await setup(place,40,id);
    await event.update({noShowGraceSeconds:30,noShowListSeconds:90});
    await assert.rejects(pickup(place,id),{code:'failed-precondition'});
    const row=(await queue(place)).rows.find(r=>r.id===id);
    assert.ok(row && !row.next);
    if(place==='council'){
      await setup(place,100,id);
      assert.ok(!(await queue(place)).rows.some(r=>r.id===id));
    }
    await event.update({noShowGraceSeconds:120,noShowListSeconds:30});
    assert.equal((await queue(place)).noShowListSeconds,120);
    await event.update({noShowListSeconds:1800});
    const snap=await ticket(place,id).get();
    await archiveTicket(snap,snap.updateTime.toMillis()+601000);
    assert.ok((await snap.ref.get()).exists);
    await snap.ref.delete();
  }
});

test('client access follows enrollment, personal mode and suspension while server edits still work',async t=>{
  const {initializeApp,deleteApp}=await import('firebase/app');
  const {getAuth,connectAuthEmulator}=await import('firebase/auth');
  const {getFirestore:clientDb,connectFirestoreEmulator,doc,getDocFromServer,setDoc,terminate,collection,where,query,getDocs,orderBy,limit}=await import('firebase/firestore');
  const app=initializeApp({projectId:process.env.GCLOUD_PROJECT,apiKey:'demo-only'},'guards');
  const auth=getAuth(app);
  connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
  const {user}=await verifiedUser(auth),uid=user.uid,client=clientDb(app);
  const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(client,host,Number(port));
  t.after(async()=>{await terminate(client);await deleteApp(app);});
  const read=path=>getDocFromServer(doc(client,path));
  const blocked=path=>assert.rejects(read(path),{code:'permission-denied'});
  const ref=db.doc('users/guard-profile'),route=db.doc('users/_directory/profileIds/'+uid);
  assert.equal((await read('users/'+uid)).exists(),false);
  await blocked('info/site');
  await route.set({profileId:ref.id});
  await ref.set({role:'admin1',status:'active'});
  await blocked('info/site');
  await ref.set({uid,role:'booth_rep',status:'active'});
  await db.doc('info/site').set({systemOpen:true,paymentsEnabled:true},{merge:true});
  assert.ok((await read('info/site')).exists());
  const personal='reservation/_alerts/customerSignals/'+uid;
  const signal='reservation/test-venue/signals/queue';
  await db.doc(personal).set({updatedAt:new Date()});
  await db.doc(signal).set({updatedAt:new Date()});
  assert.ok((await read(personal)).exists());
  await blocked(personal+'-other');
  await blocked(signal);
  const refundSignal='info/booths/items/test-venue/staff/refunds';
  const staffDoc=db.doc('info/booths/items/test-venue');
  await staffDoc.set({managerUids:[uid]});
  await db.doc(refundSignal).set({updatedAt:new Date()});
  const authTime=(await user.getIdTokenResult()).claims.auth_time;
  await ref.update({boothSession:{boothId:'test-venue',authTime}});
  for(const path of [signal,refundSignal]) assert.ok((await read(path)).exists());
  await ref.update({boothSession:{boothId:'test-venue',authTime:authTime-1}});
  for(const path of [signal,refundSignal]) await blocked(path);
  await ref.update({boothSession:{boothId:'test-venue',authTime}});
  await staffDoc.update({managerUids:[]});
  for(const path of [signal,refundSignal]) await blocked(path);
  await ref.update({boothSession:null});
  await assert.rejects(setDoc(doc(client,personal),{updatedAt:new Date()}),{code:'permission-denied'});
  await ref.update({role:'admin2',workBooth:'test-venue'});
  await blocked(signal);
  await blocked('reservation/another/signals/queue');
  await read('reservation/council/tickets/test');
  await read('reservation/council/settings/event');
  await blocked('reservation/council/settings/onsiteQr');
  await ref.update({role:'admin3'});
  await blocked('reservation/council/tickets/test');
  await blocked('reservation/council/settings/event');
  await ref.update({role:'booth_rep'});
  const order='bank/checkout/orders/guard-order',topup='bank/topup/topUpOrders/guard-charge';
  const paid='bank/checkout/orders/guard-paid';
  await db.doc(paid).set({status:'paid',payerUid:uid});
  await db.doc('info/site').update({paymentsEnabled:false});
  assert.ok((await read(paid)).exists());
  await db.doc(paid).update({payerUid:'another-payer'});
  await blocked(paid);
  await db.doc(order).set({status:'pending',expiresAt:new Date(Date.now()+60000),bookingUid:uid});
  await blocked(order);
  await db.doc('info/site').update({paymentsEnabled:true});
  await db.doc(order).update({bookingUid:'another-payer'});
  await blocked(order);
  await db.doc(order).update({bookingUid:uid,expiresAt:new Date(0)});
  await blocked(order);
  await db.doc(paid).delete();
  const pending={status:'pending',expiresAt:new Date(Date.now()+180000)};
  await db.doc(order).set({...pending,source:'boothReservation',bookingUid:'another'});
  await blocked(order);
  await db.doc(order).update({bookingUid:uid});
  assert.equal((await read(order)).get('bookingUid'),uid);
  for(const data of [{source:'councilOnsite'},{festivalBoothId:'class-1'}]){
    await db.doc(order).set({...pending,...data});
    assert.ok((await read(order)).exists());
  }
  await db.doc(topup).set({uid,createdAt:new Date()});
  assert.equal((await getDocs(query(collection(client,'bank/topup/topUpOrders'),where('uid','==',uid),orderBy('createdAt','desc'),limit(1)))).size,1);
  await ref.update({boothSession:{authTime:(await user.getIdTokenResult()).claims.auth_time}});
  await blocked(order);await blocked(topup);
  await ref.update({role:'deposit_checker',boothSession:null});
  await blocked(order);await blocked('bank/topup/depositEvents/test');
  await ref.update({role:'admin1'});
  await blocked('bank/topup/collectorDevices/test');
  await assert.rejects(setDoc(doc(client,'info/site'),{systemOpen:false}),{code:'permission-denied'});
  await ref.update({status:'suspended'});
  await blocked('bingo/state/boards/'+uid);
  await blocked('info/site');
  await ref.update({status:'active',role:'teacher'});
  assert.ok((await read(order)).exists());
  await ref.update({withdrawalId:'pending'});
  await blocked(order);
  await db.doc(order).delete();await db.doc(topup).delete();await route.delete();await ref.delete();
});

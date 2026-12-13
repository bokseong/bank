import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {createTopUpOrderV2, claimQueuedTopUpOrderV2, adjustUserBalance, extendTopUpOrderV2,
  expireStaleTopUpRequests, cancelTopUpRequestV2} from '../bank/index.js';
import {createReservation, getPublicSettings} from '../reservation/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore();
const run=(fn,uid,data={})=>fn.run({auth:{uid,token:{auth_time:1}},data});
const config=db.doc('info/site');
const create=uid=>run(createTopUpOrderV2,uid,{packageQuantities:{15000:1}});
const claim=(uid,id)=>run(claimQueuedTopUpOrderV2,uid,id?{queueId:id}:{resume:true});
const user=uid=>db.doc('users/'+uid);
const pending=id=>db.doc('bank/topup/topUpOrders/'+id);
const lock=uid=>db.doc('bank/topup/topUpUserLocks/'+uid);
const amountSlot=n=>db.doc('bank/topup/topupAmountLocks/'+n);
const fixture=async(ids)=>{
  await config.set({systemOpen:true,autoTopupEnabled:true,topupEnabled:true,paymentsEnabled:true});
  for(const uid of ids) await user(uid).set({uid,name:'Test',studentId:'3211',role:'member',status:'active',balance:0});
};

test('legacy grace periods do not delay reuse, and delayed expiry cannot release a new order',async()=>{
  const uid='critical-expiry';
  await fixture([uid]);
  const first=await create(uid);
  const extension=await run(extendTopUpOrderV2,uid,{orderId:first.orderId});
  assert.equal((await lock(uid).get()).get('reuseAfter').toMillis(),extension.expiresAt);
  await assert.rejects(create(uid),{code:'failed-precondition'});
  await pending(first.orderId).update({expiresAt:Timestamp.fromMillis(1)});
  await amountSlot(first.transferAmount).set({state:'reserved',version:2,orderId:first.orderId,reuseAfter:Timestamp.fromMillis(Date.now()+600000)});
  await lock(uid).update({reuseAfter:Timestamp.fromMillis(Date.now()+600000)});
  const second=await create(uid);
  assert.equal(first.transferAmount,second.transferAmount);
  await expireStaleTopUpRequests.run({});
  assert.equal((await lock(uid).get()).get('itemId'),second.orderId);
  assert.equal((await amountSlot(second.transferAmount).get()).get('orderId'),second.orderId);
  assert.equal((await claim(uid)).orderId,second.orderId);
  await pending(second.orderId).update({expiresAt:Timestamp.fromMillis(1)});
  await expireStaleTopUpRequests.run({});
  assert.equal((await lock(uid).get()).get('state'),'expired');
  assert.equal((await user(uid).get()).get('balance'),0);
  assert.equal((await create(uid)).queued,false);
});

test('waiting users precede new requests, resume by UID and get complete replay data',async()=>{
  const [a,b,c]=['critical-first','critical-second','critical-third'];
  await fixture([a,b,c]);
  const batch=db.batch();
  for(let n=14970;n<15000;n++) batch.set(amountSlot(n),{state:'reserved',reuseAfter:new Date(Date.now()+600000)});
  await batch.commit();
  const first=await create(a),second=await create(b);
  assert.equal(first.position,1);
  assert.equal(second.position,2);
  assert.equal((await claim(b)).queueId,second.queueId);
  await assert.rejects(claim(c,first.queueId),{code:'permission-denied'});
  await amountSlot(14999).update({state:'paid'});
  const last=await create(c);
  assert.equal(last.position,3);
  assert.equal((await claim(b,second.queueId)).position,2);
  const ready=await claim(a);
  assert.equal(ready.transferAmount,14999);
  const replay=await claim(a,first.queueId);
  for (const key of ['orderId','expiresAt','transferAmount','requestedPoints','status']) assert.equal(replay[key],ready[key]);
  assert.equal((await claim(a)).orderId,ready.orderId);
  await run(cancelTopUpRequestV2,b,{queueId:second.queueId});
  assert.equal((await claim(b)).queued,false);
  assert.equal((await claim(c)).position,1);
  await run(cancelTopUpRequestV2,c,{queueId:last.queueId});
});

test('site shutdown prevents manual credits and new council bookings even during the event',async t=>{
  const uid='critical-closed',admin='critical-manager';
  await fixture([uid]);
  await user(admin).set({role:'admin3',status:'active'});
  const event=db.doc('reservation/council/settings/event');
  const before=await event.get();
  t.after(async()=>{await config.update({systemOpen:true});if(before.exists)await event.set(before.data());else await event.delete();});
  await event.set({acceptingReservations:true,pauses:{},reservationStartAt:new Date(Date.now()-60000),reservationEndAt:new Date(Date.now()+600000)});
  assert.equal((await run(getPublicSettings,uid)).acceptingNow,true);
  await config.update({systemOpen:false});
  assert.equal((await run(getPublicSettings,uid)).acceptingNow,false);
  await assert.rejects(run(createReservation,uid,{customerToken:'a'.repeat(64),operationId:randomUUID(),menuId:'odeng'}),{code:'failed-precondition'});
  await assert.rejects(run(adjustUserBalance,admin,{uid,amount:100,memo:'test',operationId:randomUUID()}),{code:'failed-precondition'});
  await assert.rejects(create(uid),{code:'failed-precondition'});
  assert.equal((await user(uid).get()).get('balance'),0);
});

test('automatic top-up respects the administrator limit',async()=>{
  const uid='critical-limit';
  await fixture([uid]);
  await config.update({maxTopupAmount:5000});
  await assert.rejects(create(uid),{code:'failed-precondition'});
  const order=await run(createTopUpOrderV2,uid,{packageQuantities:{5000:1}});
  assert.equal(order.requestedPoints,5000);
  await config.update({maxTopupAmount:20000});
});

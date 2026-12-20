import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {saveOperationalConfig,createTopUpOrderV2, claimQueuedTopUpOrderV2, adjustUserBalance, extendTopUpOrderV2,
  expireStaleTopUpRequests, expireTopupOffer, cancelTopUpRequestV2} from '../bank/index.js';
import {createReservation, getPublicSettings} from '../reservation/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore();
const run=(fn,uid,data={})=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});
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

test('31 distinct amounts include both endpoints and the next applicant waits',async t=>{
  const ids=Array.from({length:33},(_,i)=>'pool31-'+i);
  await fixture(ids);
  // All suites share the emulator. Release only this test's own 18,000P slots.
  t.after(async()=>{
    const batch=db.batch();
    const owners=new Set(ids);
    const records=await db.collection('bank/topup/topUpOrders').where('requestedPoints','==',18000).get();
    for(const order of records.docs){
      if(!owners.has(order.get('uid'))) continue;
      const slot=amountSlot(order.get('transferAmount'));
      if((await slot.get()).get('orderId')===order.id) batch.delete(slot);
      batch.delete(order.ref);
    }
    const queue=await db.collection('bank/topup/topUpOrderQueues').where('requestedPoints','==',18000).get();
    for(const q of queue.docs) if(owners.has(q.get('uid'))) batch.delete(q.ref);
    for(const id of ids){batch.delete(lock(id));batch.delete(user(id));}
    await batch.commit();
  });
  const issue=uid=>run(createTopUpOrderV2,uid,{packageQuantities:{1000:18}});
  const rows=await Promise.all(ids.map(issue));
  const issued=rows.filter(r=>!r.queued);
  assert.deepEqual(issued.map(r=>r.transferAmount).sort((a,b)=>a-b),Array.from({length:31},(_,i)=>17970+i));
  for (const r of issued) assert.equal(r.subsidyAmount,18000-r.transferAmount);
  const waiting=rows.filter(r=>r.queued).sort((a,b)=>a.position-b.position);
  assert.deepEqual(waiting.map(r=>r.ahead),[0,1]);
  const q=db.doc('bank/topup/topUpOrderQueues/'+waiting[0].queueId);
  const until=Date.now()-1000;
  const fire=deadline=>expireTopupOffer.run({data:{queueId:q.id,until:deadline}});
  await q.update({offeredAt:new Date(until-30000),expiresAt:new Date(until)});
  await fire(until-1);
  assert.equal((await q.get()).get('status'),'waiting');
  await fire(until);
  await fire(until);
  assert.equal((await q.get()).get('status'),'expired');
  const tail=db.doc('bank/topup/topUpOrderQueues/'+waiting[1].queueId);
  const uid=(await tail.get()).get('uid');
  assert.equal((await claim(uid)).ahead,0);
  await amountSlot(18000).update({state:'paid'});
  assert.equal((await claim(uid)).transferAmount,18000);
  await expireTopupOffer.run({data:{queueId:tail.id,until}});
  assert.equal((await tail.get()).get('status'),'assigned');
});

test('legacy reservations stay locked at expiry without affecting a new order',async()=>{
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
  assert.notEqual(first.transferAmount,second.transferAmount);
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
  for(let n=14970;n<=15000;n++) batch.set(amountSlot(n),{state:'reserved',reuseAfter:new Date(Date.now()+600000)});
  await batch.commit();
  const first=await create(a),second=await create(b);
  assert.equal(first.position,1);
  assert.equal(second.position,2);
  assert.equal(first.ahead,0);
  assert.equal(second.ahead,1);
  assert.equal((await claim(b)).ahead,1);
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
  assert.equal((await claim(c)).ahead,0);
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
  const toggle=(who,festivalEnded)=>run(saveOperationalConfig,who,{festivalEnded});
  await assert.rejects(toggle(admin,true),{code:'permission-denied'});
  await user('closing-admin').set({role:'admin1',status:'active'});
  await toggle('closing-admin',true);
  assert.equal((await run(getPublicSettings,uid)).acceptingNow,false);
  await assert.rejects(run(createReservation,uid,{customerToken:'a'.repeat(64),operationId:randomUUID(),menuId:'odeng'}),{code:'failed-precondition'});
  await assert.rejects(run(adjustUserBalance,'closing-admin',{uid,amount:100,memo:'test',operationId:randomUUID()}),{code:'failed-precondition'});
  await assert.rejects(create(uid),{code:'failed-precondition'});
  await toggle('closing-admin',false);
  assert.equal((await run(getPublicSettings,uid)).acceptingNow,true);
  await config.update({systemOpen:false});
  assert.equal((await run(getPublicSettings,uid)).acceptingNow,false);
  await assert.rejects(run(createReservation,uid,{customerToken:'a'.repeat(64),operationId:randomUUID(),menuId:'odeng'}),{code:'failed-precondition'});
  await assert.rejects(run(adjustUserBalance,'closing-admin',{uid,amount:100,memo:'test',operationId:randomUUID()}),{code:'failed-precondition'});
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

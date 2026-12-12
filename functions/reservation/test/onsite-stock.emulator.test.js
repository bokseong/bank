import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {issueCouncilOnsiteOrder, manageBooth, createReservation, getPublicSettings, startReservationPayment, getCustomerReservation, lookupReservation} from '../index.js';
import {processOrderPayment, payReservationCheckout, extendReservationPayment, getReservationCheckout} from '../../bank/index.js';

test('council stock exhaustion blocks issued and new QR until reopened',async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  const db=getFirestore(), admin='stock-admin', buyer='stock-buyer';
  const call=(fn,uid,data)=>fn.run({auth:{uid,token:{auth_time:1}},data});
  const batch=db.batch();
  batch.set(db.doc('users/'+admin),{uid:admin,role:'admin1',status:'active'});
  batch.set(db.doc('users/'+buyer),{uid:buyer,name:'테스트',role:'member',status:'active',balance:2000});
  batch.set(db.doc('reservation/council/settings/event'),{acceptingReservations:true,pauses:{}});
  batch.set(db.doc('reservation/council/settings/onsiteQr'),{onsiteQrEnabled:true});
  batch.set(db.doc('info/site'),{systemOpen:true,paymentsEnabled:true,qrExpirySeconds:60});
  await batch.commit();
  const issue=()=>call(issueCouncilOnsiteOrder,admin,{items:[{menuId:'odeng',quantity:1}]});
  const {orderId,expiresAt}=await issue();
  assert.ok(expiresAt >= Date.now()+58000 && expiresAt <= Date.now()+60000);
  assert.equal((await db.doc('bank/checkout/orders/'+orderId).get()).get('expiresAt').toMillis(),expiresAt);
  await call(manageBooth,admin,{action:'pause',targets:['all'],reason:'sold_out',minutes:null,operationId:randomUUID()});
  assert.equal((await call(getPublicSettings,buyer,{})).pause.reason,'sold_out');
  await assert.rejects(issue(),{code:'failed-precondition'});
  await assert.rejects(call(processOrderPayment,buyer,{orderId}),{code:'failed-precondition'});
  assert.equal((await db.doc('users/'+buyer).get()).get('balance'),2000);
  await call(manageBooth,admin,{action:'resume',target:'all',operationId:randomUUID()});
  assert.equal((await call(getPublicSettings,buyer,{})).pause,null);
  const first=await call(processOrderPayment,buyer,{orderId});
  const repeat=await call(processOrderPayment,buyer,{orderId});
  assert.equal(first.transactionId,repeat.transactionId);
  assert.equal((await db.doc('users/'+buyer).get()).get('balance'),1000);
});

test('council online window gates display, creation, checkout, extension and final debit',async t=>{
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,options)=>{
    if (String(url).includes('cloudfunctions.net')) throw new Error('Unexpected remote call');
    return realFetch(url,options);
  };
  t.after(()=>{globalThis.fetch=realFetch;});
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), buyer='window-member', token='a'.repeat(64);
  const call=(fn,data={})=>fn.run({auth:{uid:buyer,token:{}},data});
  const event=db.doc('reservation/council/settings/event');
  const now=Date.now(), end=now+120000;
  const open={acceptingReservations:true,reservationStartAt:Timestamp.fromMillis(now-60000),reservationEndAt:Timestamp.fromMillis(end)};
  await db.doc('users/'+buyer).set({role:'member',status:'active',name:'학생',studentId:'2911',balance:2000});
  const create=()=>call(createReservation,{customerToken:token,menuId:'odeng',operationId:randomUUID()});
  await event.set(open);
  assert.equal((await call(getPublicSettings)).acceptingNow,true);
  const created=await create();
  const id=created.reservation.id;
  const ticket=db.doc('reservation/council/tickets/'+id);
  const checkout=db.doc('bank/checkout/reservationCheckouts/'+id);
  await ticket.update({paymentCheckoutId:id});
  const expiresAt=now+90000;
  await checkout.set({bookingUid:buyer,status:'pending',amount:1000,expiresAt:Timestamp.fromMillis(expiresAt)});
  assert.equal((await call(getCustomerReservation,{reservationId:id,customerToken:token})).reservation.currentStatus,'payment_pending');
  await checkout.update({expiresAt:Timestamp.fromMillis(now-1)});
  assert.equal((await call(getCustomerReservation,{reservationId:id,customerToken:token})).reservation.currentStatus,'expired');
  await checkout.update({expiresAt:Timestamp.fromMillis(expiresAt)});
  assert.equal((await call(lookupReservation,{studentId:'2911',studentName:'학생',recoveryCode:created.recoveryCode})).reservation.id,id);
  const extend=()=>call(extendReservationPayment,{id,council:true,expiresAt});
  assert.equal((await extend()).expiresAt,end);
  assert.equal((await call(getReservationCheckout,{checkoutId:id})).checkout.expiresAt,end);
  for (const change of [{reservationStartAt:Timestamp.fromMillis(now+60000)}, {reservationEndAt:Timestamp.fromMillis(now-1)},
      {reservationEndAt:null}, {acceptingReservations:false}, {breakActive:true}, {pauses:{all:{reason:'break',until:null}}}]) {
    await event.set({...open,...change});
    assert.equal((await call(getPublicSettings)).acceptingNow,false);
    for (const attempt of [create,extend,()=>call(startReservationPayment,{reservationId:id,customerToken:token}),
      ()=>call(getReservationCheckout,{checkoutId:id}),()=>call(payReservationCheckout,{checkoutId:id})]) {
      await assert.rejects(attempt(),{code:'failed-precondition'});
    }
    assert.equal((await checkout.get()).get('status'),'pending');
    assert.equal((await db.doc('users/'+buyer).get()).get('balance'),2000);
  }
});

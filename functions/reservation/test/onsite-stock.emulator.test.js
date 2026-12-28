import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {getDatabase} from 'firebase-admin/database';
import {confirmBankPayment} from '../index.js';
import {createReservationCheckout} from '../../bank/index.js';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {issueCouncilOnsiteOrder, manageBooth, createReservation, getPublicSettings, startReservationPayment, getCustomerReservation, lookupReservation} from '../index.js';
import {processOrderPayment, payReservationCheckout, extendReservationPayment, getReservationCheckout} from '../../bank/index.js';
import {findMenu} from '../menu.js';

const price=findMenu('odeng').price;

test('council stock exhaustion blocks issued and new QR until reopened',async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), admin='stock-admin', buyer='stock-buyer';
  const call=(fn,uid,data)=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});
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
  assert.equal((await db.doc('users/'+buyer).get()).get('balance'),2000-price);
});

test('council checkout verifies owner, deadline, amount and commits the queue with exactly one debit without HTTP',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  for (const host of [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_DATABASE_EMULATOR_HOST]) {
    assert.match(host || '', /^(localhost|127\.0\.0\.1):/);
  }
  const app=express();
  app.use(express.json({verify(req,res,buf){req.rawBody=buf;}}));
  app.post('/createReservationCheckout',createReservationCheckout);
  app.post('/confirmBankPayment',confirmBankPayment);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,options)=>{
    const target=new URL(url);
    if (target.hostname.endsWith('cloudfunctions.net')) return realFetch('http://127.0.0.1:'+server.address().port+target.pathname,options);
    return realFetch(url,options);
  };
  t.after(()=>{globalThis.fetch=realFetch;getDatabase().goOffline();server.close();});
  const db=getFirestore(), buyer='council-local-buyer', other='council-local-other';
  const call=(fn,data,uid=buyer)=>fn.run({auth:{uid,token:{email_verified:true,}},data});
  const config=db.doc('info/site');
  await config.set({systemOpen:true,paymentsEnabled:true});
  await db.doc('reservation/council/settings/event').set({acceptingReservations:true,
    reservationStartAt:new Date(Date.now()-60000),reservationEndAt:new Date(Date.now()+600000)});
  for (const uid of [buyer,other]) await db.doc('users/'+uid).set({role:'member',status:'active',name:'Test',studentId:'2111',balance:2000});
  const merchant=db.doc('users/reservation-system');
  await merchant.set({role:'settlement',systemMerchant:true,status:'active',balance:0});
  const customerToken='b'.repeat(64);
  const {reservation}=await call(createReservation,{customerToken,menuId:'odeng',operationId:randomUUID()});
  const id=reservation.id, data={checkoutId:id};
  assert.match(id,/^council-food-\d{4,}$/);
  assert.equal(reservation.reservationNo,id);
  await call(startReservationPayment,{reservationId:id,customerToken});
  const order=db.doc('bank/checkout/reservationCheckouts/'+id);
  const original=(await order.get()).data();
  assert.equal(original.reservationId,id);
  assert.equal(original.reservationNo,id);
  const legacy={...original};
  delete legacy.bookingUid;
  await order.set(legacy);
  await assert.rejects(call(getReservationCheckout,data,other),{code:'permission-denied'});
  assert.equal((await call(getReservationCheckout,data)).checkout.amount,price);
  for (const change of [{amount:999},{expiresAt:null},{reservationNo:'council-99999999'},{reservationNo:'R-0001'},{reservationId:'other-0001'}]) {
    await order.set({...original,...change});
    await assert.rejects(call(payReservationCheckout,data),{code:'failed-precondition'});
  }
  await order.set(original);
  await config.update({reservationsEnabled:false});
  await assert.rejects(call(createReservation,{customerToken,menuId:'odeng',operationId:randomUUID()}),{code:'failed-precondition'});
  await assert.rejects(call(payReservationCheckout,data),{code:'failed-precondition'});
  await config.update({reservationsEnabled:true,maxPayment:price-1});
  await assert.rejects(call(payReservationCheckout,data),{code:'failed-precondition'});
  assert.equal((await merchant.get()).get('balance'),0);
  await config.update({maxPayment:1000000});
  let remoteCalls=0;
  globalThis.fetch=(url,options)=>{
    if(String(url).endsWith('/confirmBankPayment')) {remoteCalls++; throw Error('callback unavailable');}
    return realFetch(url,options);
  };
  const attempts=await Promise.all([call(payReservationCheckout,data),call(payReservationCheckout,data)]);
  assert.deepEqual(attempts.map(a=>a.alreadyPaid).sort(),[false,true]);
  assert.equal(remoteCalls,0);
  const ticket=(await db.doc('reservation/council/tickets/'+id).get()).data();
  assert.equal(ticket.currentStatus,'waiting');
  assert.ok(ticket.queueOrder>0);
  assert.equal(ticket.paymentTransactionId,(await order.get()).get('transactionId'));
  assert.equal((await order.get()).get('callbackState'),'delivered');
  assert.equal((await db.doc('reservation/council/tickets/'+id).get()).get('paymentStatus'),'paid');
  assert.equal((await db.doc('users/'+buyer).get()).get('balance'),2000-price);
  assert.equal((await merchant.get()).get('balance'),price);

  // A bad checkout in one burst must not block any other payer or skip a
  // queue position. Check both counters and the combined merchant credit.
  const buyers=Array.from({length:6},(_,i)=>'batch-buyer-'+i);
  await Promise.all(buyers.map((uid,i)=>db.doc('users/'+uid).set({
    role:'member',status:'active',name:'Test',studentId:String(9100+i),balance:i===2?0:1000
  })));
  globalThis.fetch=(url,options)=>{
    const target=new URL(url);
    if(target.hostname.endsWith('cloudfunctions.net')) return realFetch('http://127.0.0.1:'+server.address().port+target.pathname,options);
    return realFetch(url,options);
  };
  const rows=await Promise.all(buyers.map(async uid=>{
    const {reservation:r}=await call(createReservation,{customerToken,menuId:'odeng',operationId:randomUUID()},uid);
    await call(startReservationPayment,{reservationId:r.id,customerToken},uid);
    return r.id;
  }));
  const charge=(id,i)=>call(payReservationCheckout,{checkoutId:id},buyers[i]);
  const settled=await Promise.allSettled(rows.map(charge));
  assert.equal(settled[2].reason.code,'failed-precondition');
  assert.equal(settled.filter(r=>r.status==='fulfilled').length,5);
  const docs=await db.getAll(...rows.map(id=>db.doc('reservation/council/tickets/'+id)));
  assert.equal(new Set(docs.map(d=>d.get('reservationNo'))).size,6);
  assert.ok(docs.every(d=>d.get('reservationNo')===d.id && d.get('reservationId')===d.id));
  assert.equal(docs[2].get('currentStatus'),'payment_pending');
  const paid=docs.filter(d=>d.get('paymentStatus')==='paid');
  assert.equal(new Set(paid.map(d=>d.get('lastEventId'))).size,5);
  assert.deepEqual(paid.map(d=>d.get('queueOrder')).sort((a,b)=>a-b),[1,2,3,4,5].map(n=>ticket.queueOrder+n));
  assert.equal((await charge(rows[0],0)).alreadyPaid,true);
  assert.equal((await merchant.get()).get('balance'),price*6);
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
  const call=(fn,data={})=>fn.run({auth:{uid:buyer,token:{email_verified:true,}},data});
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

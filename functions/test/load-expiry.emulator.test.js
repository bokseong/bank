import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import webpush from 'web-push';
import {checkCollectorHealth} from '../bank/collector-health.js';
import {festivalDesk,createPaymentReversalRequest,resolveTopUpReviewV2,saveOperationalConfig,listCollectorAccounts,topupQueueChanged,listPendingTopUpOrdersV2,createTopUpOrderV2,extendTopUpOrderV2,claimQueuedTopUpOrderV2,expireStaleTopUpRequests,
  ingestDepositNotificationV2,processOrderPayment} from '../bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '',/^(127\.0\.0\.1|localhost):/);
assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore();
const run=(fn,uid,data={})=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1,collector:uid==='load-checker'}},data});
const order=id=>db.doc('bank/topup/topUpOrders/'+id);
const slot=n=>db.doc('bank/topup/topupAmountLocks/'+n);
const user=uid=>db.doc('users/'+uid);
const issue=uid=>run(createTopUpOrderV2,uid,{packageQuantities:{1000:12}});
async function seed(ids){
  const batch=db.batch();
  for (const uid of ids) batch.set(user(uid),{uid,name:uid,role:uid==='load-checker'?'deposit_checker':'member',status:'active',balance:0});
  batch.set(db.doc('info/site'),{systemOpen:true,paymentsEnabled:true,autoTopupEnabled:true});
  await batch.commit();
}
test('expiry quarantines the amount before the schedule, then reconciles one late receipt',async t=>{
  const a='load-first',b='load-next';
  await seed([a,b,'load-checker']);
  const prefs=db.doc('reservation/_alerts/waitAlertSettings/'+a);
  await prefs.set({enabled:true});
  await db.doc('reservation/_alerts/waitPushDevices/expiryDemo').set({uid:a});
  const original=webpush.sendNotification;
  const sent=[];
  webpush.sendNotification=async (_,payload)=>sent.push(JSON.parse(payload));
  t.after(()=>{webpush.sendNotification=original;});
  const first=await issue(a);
  const late=new Date(Date.now()-10);
  await order(first.orderId).update({expiresAt:late});
  await slot(first.transferAmount).update({expiresAt:late,reuseAfter:late});
  const next=await issue(b);
  assert.notEqual(first.transferAmount,next.transferAmount);
  await expireStaleTopUpRequests.run({});
  await expireStaleTopUpRequests.run({});
  assert.equal(sent.length,1);
  assert.equal(sent[0].topupExpired,true);
  assert.equal(sent[0].uid,a);
  assert.equal((await order(first.orderId).get()).get('status'),'expired');
  assert.equal((await slot(next.transferAmount).get()).get('orderId'),next.orderId);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const event={deviceId:'expiry-device',notificationKey:'timestamp',sourcePackage:'bank.test',receivedAt:Date.now(),amount:first.transferAmount,senderName:a,nonce:randomUUID()};
  await db.doc('bank/topup/collectorDevices/'+event.deviceId).set({uid:'load-checker',status:'active',allowedPackages:['bank.test'],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
  const admin='load-admin';
  await user(admin).set({uid:admin,role:'admin1',status:'active'});
  const id=(await order(first.orderId).get()).get('collectorReviewId');
  const review=db.doc('bank/topup/depositEvents/'+id);
  const close={decision:'close',reviewEventId:id,reason:'no transfer'};
  assert.equal((await review.get()).get('reason'),'deadline_elapsed');
  assert.equal((await slot(first.transferAmount).get()).get('state'),'review');
  await run(resolveTopUpReviewV2,admin,{...close,decision:'hold'});
  assert.equal((await slot(first.transferAmount).get()).get('state'),'review');
  const lateResult=await run(ingestDepositNotificationV2,'load-checker',{event});
  assert.equal(lateResult.reason,'late_receipt');
  assert.equal((await run(ingestDepositNotificationV2,'load-checker',{event})).state,'duplicate');
  await assert.rejects(run(resolveTopUpReviewV2,admin,close),{code:'aborted'});
  for(const uid of [a,b])assert.equal((await user(uid).get()).get('balance'),0);
  const confirm={eventId:id,receiptId:(await review.get()).get('receiptId')};
  const results=await Promise.all([admin,'load-checker'].map(uid=>run(resolveTopUpReviewV2,uid,confirm)));
  assert.deepEqual(results.map(r=>r.state).sort(),['already_confirmed','paid']);
  assert.equal((await user(a).get()).get('balance'),12000);
  assert.equal((await slot(first.transferAmount).get()).get('state'),'paid');
  const nextIssue=await issue(a);
  assert.ok(nextIssue.transferAmount>=11970 && nextIssue.transferAmount<=12000);
});

test('concurrent amount groups keep one order per member and recover after rejection',async t=>{
  const ids=Array.from({length:24},(_,i)=>'amount-turn-'+i);
  await seed(ids);
  t.after(async()=>{
    const own=await db.collection('bank/topup/topUpOrders').where('uid','in',ids).get();
    const batch=db.batch();
    for(const doc of own.docs) {
      const ref=slot(doc.get('transferAmount'));
      if((await ref.get()).get('orderId')===doc.id) batch.delete(ref);
      batch.delete(doc.ref);
    }
    for(const id of ids) {
      batch.delete(user(id));
      batch.delete(db.doc('bank/topup/topUpUserLocks/'+id));
    }
    await batch.commit();
  });
  const apply=(uid,n)=>run(createTopUpOrderV2,uid,{packageQuantities:{1000:n}});
  const results=await Promise.allSettled([
    apply('amount-turn-unregistered',16),
    ...ids.map((uid,i)=>apply(uid,16+i%2)),
    apply(ids[0],17),
  ]);
  const accepted=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
  assert.equal(accepted.length,ids.length);
  assert.equal(new Set(accepted.map(o=>o.transferAmount)).size,ids.length);
  assert.equal(results[0].reason.code,'permission-denied');
  const orders=await db.getAll(...accepted.map(o=>order(o.orderId)));
  assert.deepEqual(orders.map(o=>o.get('uid')).sort(),ids.slice().sort());
  assert.ok(orders.every(o=>o.get('status')==='pending' && !o.get('transactionId')));
});

test('unpaid closure releases only after review, new-only stop permits extensions',async()=>{
  const admin='load-admin',uid='no-bank-receipt';
  await seed([uid,'blocked-new']);
  await user(admin).set({uid:admin,status:'active',role:'admin1'});
  await user(uid).update({studentId:'9017'});
  const first=await issue(uid);
  const lookup=(studentId,reviewFilter)=>run(listPendingTopUpOrdersV2,admin,{studentId,reviewFilter});
  await assert.rejects(lookup('901'),{code:'invalid-argument'});
  await assert.rejects(run(listPendingTopUpOrdersV2,uid,{studentId:'9017'}),{code:'permission-denied'});
  assert.deepEqual((await lookup('9017')).orders.map(o=>o.id),[first.orderId]);
  assert.equal((await lookup('9018')).orderCount,0);
  await db.doc('info/site').update({newTopupsEnabled:false});
  await assert.rejects(issue('blocked-new'),{code:'failed-precondition'});
  await run(extendTopUpOrderV2,uid,{orderId:first.orderId});
  await order(first.orderId).update({expiresAt:new Date(1)});
  await expireStaleTopUpRequests.run({});
  const id=(await order(first.orderId).get()).get('collectorReviewId');
  const close={decision:'close',reviewEventId:id,reason:'checked statement'};
  await run(resolveTopUpReviewV2,admin,{...close,decision:'hold'});
  const held=await run(listPendingTopUpOrdersV2,admin,{reviewFilter:'held'});
  assert.ok(held.reviews.every(e=>e.held));
  assert.equal(held.reviewCount,held.heldCount);
  assert.deepEqual((await lookup('9017','held')).reviews.map(r=>r.id),[id]);
  assert.equal((await lookup('9017','new')).reviewCount,0);
  assert.equal((await lookup('9018')).reviewCount,0);
  await assert.rejects(run(resolveTopUpReviewV2,'load-checker',close),{code:'permission-denied'});
  await run(resolveTopUpReviewV2,admin,close);
  assert.equal((await user(uid).get()).get('balance'),0);
  await db.doc('info/site').update({newTopupsEnabled:true});
  assert.equal((await slot(first.transferAmount).get()).get('state'),'released');
  assert.ok((await issue('blocked-new')).transferAmount);
});

test('heartbeat rejection diagnostics require valid ownership and do not affect health',async t=>{
  const uid='load-checker',deviceId='reject-demo',other='other-checker';
  await seed([uid,other]);
  await user(other).update({role:'deposit_checker'});
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const device=db.doc('bank/topup/collectorDevices/'+deviceId);
  const health=db.doc('bank/topup/collectorHealth/'+deviceId);
  t.after(async()=>{await Promise.all([device.delete(),health.delete()]);});
  await device.set({uid,status:'active',allowedPackages:['test.bank'],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  let at=Date.now();
  const ping=(id=uid,token={},bad=false)=>{
    at++;
    const signature=bad?'invalid':sign('sha256',Buffer.from(['heartbeat',deviceId,id,at].join('|')),privateKey).toString('base64');
    return ingestDepositNotificationV2.run({auth:{uid:id,token:{collector:true,email_verified:true,auth_time:1,...token}},data:{heartbeat:{deviceId,at,signature}}});
  };
  const denied=(promise,reason)=>assert.rejects(promise,e=>e.code==='permission-denied' && e.httpErrorCode.status===403 && e.details.reason===reason);
  await ping();
  const initial=(await health.get()).data();
  await denied(ping(other),'device_ineligible');
  await denied(ping(uid,{},true),'signature_invalid');
  await user(uid).update({passkeyId:'test',passkeyLockedAt:new Date()});
  const token={passkeyLogin:'test',passkeyRole:'deposit_checker',firebase:{sign_in_provider:'custom'}};
  await denied(ping(uid,token,true),'passkey_session_invalid');
  assert.deepEqual((await health.get()).data(),initial);
  await denied(ping(uid,token),'passkey_session_invalid');
  const {lastRejectedAt,lastRejectReason,rejectCount,...rest}=(await health.get()).data();
  assert.ok(lastRejectedAt.toMillis());
  assert.equal(lastRejectReason,'passkey_session_invalid');
  assert.equal(rejectCount,1);
  assert.deepEqual(rest,initial);
  await checkCollectorHealth(db);
  assert.notEqual((await db.doc('info/site').get()).get('collectorPaused'),true);
  await user(uid).update({role:'member'});
  await denied(ping(),'account_ineligible');
  assert.equal((await health.get()).get('rejectCount'),2);
  await user(uid).update({role:'deposit_checker'});
  await ping();
  for(const key of ['rejectCount','lastRejectedAt','lastRejectReason']) assert.equal((await health.get()).get(key),undefined);
});

test('signed heartbeat, single outage and recovery, admin only status',async()=>{
  const uid='load-checker',deviceId='health-demo';
  await seed([uid]);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  await db.doc('bank/topup/collectorDevices/'+deviceId).set({uid,status:'active',publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  const ping=at=>run(ingestDepositNotificationV2,uid,{heartbeat:{deviceId,at,signature:sign('sha256',Buffer.from(['heartbeat',deviceId,uid,at].join('|')),privateKey).toString('base64')}});
  const now=Date.now();
  await ping(now);
  await assert.rejects(ping(now),{code:'failed-precondition'});
  const devices=async userId=>(await run(listCollectorAccounts,userId,{devicesOnly:true})).devices.find(d=>d.id===deviceId);
  await assert.rejects(devices(uid),{code:'permission-denied'});
  assert.equal((await devices('load-admin')).status,'online');
  await db.doc('bank/topup/collectorHealth/'+deviceId).update({lastHeartbeatAt:new Date(now-181000)});
  await checkCollectorHealth(db);
  await checkCollectorHealth(db);
  assert.equal((await devices('load-admin')).status,'offline');
  await ping(Date.now());
  const warnings=await db.collection('bank/topup/collectorWarnings').where('deviceId','==',deviceId).get();
  assert.deepEqual(warnings.docs.map(w=>w.get('state')).sort(),['offline','online']);
  assert.equal((await devices('load-admin')).status,'online');
});

test('admin review, outage and recovery notify only level one, once per change',async t=>{
  const admin='alert-admin', member='alert-member';
  const sent=[],original=webpush.sendNotification;
  webpush.sendNotification=async (_,payload)=>sent.push(JSON.parse(payload));
  t.after(()=>{webpush.sendNotification=original;});
  for(const uid of [admin,member]) {
    await user(uid).set({uid,status:'active',role:uid===admin?'admin1':'admin2'});
    await db.doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:true});
    await db.doc('reservation/_alerts/waitPushDevices/'+uid).set({uid,subscription:{}});
  }
  const review=db.collection('bank/topup/depositEvents').doc();
  async function publish(ref,kind,data) {
    const before=await ref.get();
    await ref.set(data,{merge:true});
    const after=await ref.get();
    for(let i=0;i<2;i++) await topupQueueChanged.run({params:{kind},data:{before,after}});
  }
  await publish(review,'depositEvents',{state:'review_required',reason:'deadline_elapsed'});
  await publish(review,'depositEvents',{state:'review_required',reason:'late_receipt',receiptId:'test'});
  await review.update({state:'closed_unpaid'});
  for(const state of ['offline','online']) {
    await db.doc('bank/topup/collectorHealth/alert-demo').set({offline:state==='offline'});
    await publish(db.collection('bank/topup/collectorWarnings').doc(),'collectorWarnings',{state,deviceId:'alert-demo'});
  }
  const kinds=()=>sent.filter(p=>p.uid===admin).map(p=>p.kind);
  assert.deepEqual(kinds(),['review','late']);
  const site=db.doc('info/site');
  const transition=state=>publish(db.collection('bank/topup/collectorWarnings').doc(),'collectorWarnings',{pool:true,state,incident:'active'});
  await site.set({collectorIncident:'active',collectorPaused:true,collectorRecovered:false,autoTopupEnabled:false},{merge:true});
  await transition('stopped');
  assert.deepEqual(kinds(),['review','late']);
  await site.update({autoTopupEnabled:true});
  await transition('stopped');
  await site.update({collectorRecovered:true});
  await transition('recovered');
  await site.update({collectorPaused:false,collectorRecovered:false});
  assert.deepEqual(kinds(),['review','late','offline','online']);
  assert.ok(!sent.some(p=>p.uid===member));
});

test('separate notifications stay visible and locked, unregistered payments fail closed, admin export only',async()=>{
  const uid='review-demo',admin='load-admin',checker='load-checker';
  await seed([uid,checker]);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const deviceId='split-demo';
  await db.doc('bank/topup/collectorDevices/'+deviceId).set({uid:checker,status:'active',allowedPackages:['bank.test'],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  // Use a different amount band from the preceding late-deposit test.
  const o=await run(createTopUpOrderV2,uid,{packageQuantities:{1000:13}});
  const send=async (senderName,sourcePackage='bank.test')=>{
    const event={deviceId,notificationKey:randomUUID(),sourcePackage,receivedAt:Date.now(),amount:o.transferAmount,senderName,nonce:randomUUID()};
    event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
    return run(ingestDepositNotificationV2,checker,{event});
  };
  const invalid=await send('unknown','test.other');
  await assert.rejects(run(resolveTopUpReviewV2,admin,{eventId:invalid.eventId}),{code:'failed-precondition'});
  assert.equal((await send('first')).state,'paid');
  const second=await send('second'),third=await send('third');
  assert.equal(second.reason,'additional_deposit');
  assert.equal(third.reason,'additional_deposit');
  assert.equal((await user(uid).get()).get('balance'),13000);
  const close=id=>run(resolveTopUpReviewV2,admin,{reviewEventId:id,decision:'close',reason:'bank reconciled'});
  await close(second.eventId);
  assert.deepEqual((await slot(o.transferAmount).get()).get('extraReviews'),[third.eventId]);
  await assert.rejects(run(listPendingTopUpOrdersV2,checker,{exportPage:true}),{code:'permission-denied'});
  const summary=await run(listPendingTopUpOrdersV2,admin,{countsOnly:true,total:13000});
  for(const key of ["capacity","available","total"]) assert.ok(!Object.hasOwn(summary,key));
  assert.ok(summary.ambiguous>=1 && summary.unresolved>=o.transferAmount);
  // Previous releases recorded labels. Never return them through the UI or CSV.
  await db.doc('bank/topup/depositEvents/'+third.eventId).update({senderName:'legacy-label'});
  const list=await run(listPendingTopUpOrdersV2,admin);
  assert.ok(list.reviews.every(r=>!('senderName' in r)));
  const exported=await run(listPendingTopUpOrdersV2,admin,{exportPage:true});
  assert.ok(exported.rows.length>0 && exported.rows.every(r=>!r.signature && !r.uid && !r.deviceId && !("sender" in r)));
  await close(third.eventId);
  assert.deepEqual((await slot(o.transferAmount).get()).get('extraReviews'),[]);
});

test('first connection, signed package sync, all down stop and explicit recovery',async t=>{
  const uid='load-checker',deviceId='monitor-example',admin='load-admin';
  const devices=db.collection('bank/topup/collectorDevices'),site=db.doc('info/site');
  const previous=await devices.where('status','==','active').get();
  await Promise.all(previous.docs.map(d=>d.ref.update({status:'inactive'})));
  const target=devices.doc(deviceId);
  t.after(async()=>{
    await target.delete();
    await Promise.all(previous.docs.map(d=>d.ref.update({status:'active'})));
    await site.set({autoTopupEnabled:true,systemOpen:true});
  });
  await seed([uid,'offline-client','extending-client']);
  const pending=await issue('extending-client');
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  await target.set({uid,status:'active',allowedPackages:['bank.test'],updatedAt:new Date(Date.now()-310000),
    publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  await checkCollectorHealth(db);
  await checkCollectorHealth(db);
  assert.equal((await db.collection('bank/topup/collectorWarnings').where('deviceId','==',deviceId).get()).size,1);
  assert.equal((await site.get()).get('collectorPaused'),true);
  await assert.rejects(issue('offline-client'),{code:'failed-precondition'});
  await run(extendTopUpOrderV2,'extending-client',{orderId:pending.orderId});
  const resume=actor=>run(saveOperationalConfig,actor,{resumeCollectors:true});
  await assert.rejects(resume(admin),{code:'failed-precondition'});
  const ping=applied=>{
    const at=Date.now(),signature=sign('sha256',Buffer.from(['heartbeat-v2',deviceId,uid,at,applied].join('|')),privateKey).toString('base64');
    return run(ingestDepositNotificationV2,uid,{heartbeat:{at,signature,applied,deviceId}});
  };
  assert.deepEqual((await ping('')).allowedPackages,['bank.test']);
  await assert.rejects(resume(admin),{code:'failed-precondition'});
  await ping('bank.test');
  await checkCollectorHealth(db);
  assert.equal((await site.get()).get('collectorRecovered'),true);
  const incident=(await site.get()).get('collectorIncident');
  assert.ok(incident);
  const health=db.doc('bank/topup/collectorHealth/'+deviceId);
  await health.update({lastHeartbeatAt:new Date(Date.now()-200000)});
  await checkCollectorHealth(db);
  await ping('bank.test');
  await checkCollectorHealth(db);
  const notices=await db.collection('bank/topup/collectorWarnings').where('incident','==',incident).get();
  assert.deepEqual(notices.docs.map(d=>d.get('state')).sort(),['recovered','stopped']);
  await assert.rejects(issue('offline-client'),{code:'failed-precondition'});
  await assert.rejects(resume(uid),{code:'permission-denied'});
  await site.update({newTopupsEnabled:false});
  await resume(admin);
  await assert.rejects(issue('offline-client'),{code:'failed-precondition'});
  await site.update({newTopupsEnabled:true});
  assert.ok((await issue('offline-client')).transferAmount);
});

test('a deadline extension survives resume and the old expiry task, disabled alerts stay silent',async t=>{
  const uid='load-extension';
  await seed([uid]);
  const result=await issue(uid);
  const extend=await run(extendTopUpOrderV2,uid,{orderId:result.orderId});
  const resumed=await run(claimQueuedTopUpOrderV2,uid,{resume:true});
  assert.equal(resumed.extensionCount,1);
  assert.equal(resumed.expiresAt,result.expiresAt+120000);
  assert.equal((await slot(result.transferAmount).get()).get('reuseAfter').toMillis(),extend.expiresAt);
  await expireStaleTopUpRequests.run({});
  assert.equal((await order(result.orderId).get()).get('status'),'pending');
  await db.doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:false});
  await db.doc('reservation/_alerts/waitPushDevices/expiryOff').set({uid});
  const original=webpush.sendNotification;
  let sent=0;webpush.sendNotification=async()=>{sent++};
  t.after(()=>{webpush.sendNotification=original;});
  await order(result.orderId).update({expiresAt:new Date(Date.now()-5)});
  await expireStaleTopUpRequests.run({});
  assert.equal(sent,0);
  assert.equal((await order(result.orderId).get()).get('expiryNotice'),'skipped');
});

test('a failed payment in a burst is isolated, with one sale per successful order',async()=>{
  const ids=Array.from({length:12},(_,i)=>'load-payer-'+i);
  const shop='load-merchant',booth='load-demo';
  await seed(ids);
  const batch=db.batch();
  batch.set(user(shop),{uid:shop,status:'active',role:'settlement',systemMerchant:true,balance:0});
  batch.set(db.doc('info/booths/items/'+booth),{merchantUid:shop,name:'test',visible:true,products:[{name:'item',price:100}]});
  ids.forEach((uid,i)=>{
    if(i!==5)batch.update(user(uid),{balance:100});
    batch.set(db.doc('bank/checkout/orders/demo-'+uid),{shopUid:shop,festivalBoothId:booth,amount:100,status:'pending',
      expiresAt:new Date(Date.now()+60000),items:[{name:'item',price:100,quantity:1}]});
  });
  await batch.commit();
  const pay=uid=>run(processOrderPayment,uid,{orderId:'demo-'+uid});
  const toggle=(uid,paused)=>run(saveOperationalConfig,uid,{boothPayments:{id:booth,paused}});
  await user('load-admin').set({role:'admin1',status:'active'});
  await assert.rejects(toggle(ids[0],true),{code:'permission-denied'});
  await toggle('load-admin',true);
  await assert.rejects(pay(ids[0]),{code:'failed-precondition'});
  assert.equal((await user(ids[0]).get()).get('balance'),100);
  await toggle('load-admin',false);
  await db.doc('info/site').update({'paymentStops.other':true});
  const status=await Promise.allSettled([...ids,ids[0]].map(pay));
  assert.equal(status.filter(item=>item.status==='rejected').length,1);
  assert.equal(status[5].reason.code,'failed-precondition');
  assert.equal(status[0].value.transactionId,status.at(-1).value.transactionId);
  assert.equal((await user(shop).get()).get('balance'),1100);
  const tickets=await db.collection('reservation/'+booth+'/tickets').get();
  assert.equal(tickets.size,11);
  assert.equal(new Set(tickets.docs.map(d=>d.get('number'))).size,11);

  // One merchant, distinct buyers and a repeated approval of the same sale.
  const sales=status.slice(0,ids.length).flatMap((item,i)=>item.status==='fulfilled'
    ? [{uid:ids[i],transactionId:item.value.transactionId}] : []);
  await db.doc('info/site').update({refundEnabled:true});
  await Promise.all(sales.map(({uid,transactionId})=>
    run(createPaymentReversalRequest,uid,{transactionId,kind:'refund'})));
  const approve=({transactionId})=>run(festivalDesk,'load-admin',{action:'refund',boothId:booth,saleId:transactionId});
  await Promise.all([...sales,sales[0]].map(approve));
  assert.equal((await user(shop).get()).get('balance'),0);
  for(const {uid,transactionId} of sales) {
    assert.equal((await user(uid).get()).get('balance'),100);
    const refunds=await db.collection('bank/ledger/transactions').where('originalTransactionId','==',transactionId).get();
    assert.equal(refunds.size,1);
  }
});

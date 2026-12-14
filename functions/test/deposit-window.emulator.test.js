import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createTopUpOrderV2,extendTopUpOrderV2,ingestDepositNotificationV2,confirmTopUpOrderV2,resolveTopUpReviewV2} from '../bank/index.js';

test('three minutes to deposit, one two-minute owner extension, signed notification credits once',async()=>{
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  const db=getFirestore(), member='deposit-window-member', other='deposit-window-other', checker='deposit-window-checker';
  for (const uid of [member,other,checker]) await db.doc('users/'+uid).set({role:uid===checker?'deposit_checker':'member',status:'active',balance:0});
  await db.doc('info/site').set({autoTopupEnabled:true,topupOrderExpirySeconds:600});
  const call=(fn,uid,data)=>fn.run({auth:{uid,token:{collector:uid===checker}},data});
  const start=Date.now();
  const order=await call(createTopUpOrderV2,member,{packageQuantities:{1000:1}});
  assert.ok(order.expiresAt>=start+180000 && order.expiresAt<=Date.now()+180000);
  const input={orderId:order.orderId};
  await assert.rejects(call(extendTopUpOrderV2,other,input),{code:'permission-denied'});
  assert.equal((await call(extendTopUpOrderV2,member,input)).expiresAt,order.expiresAt+120000);
  await assert.rejects(call(extendTopUpOrderV2,member,input),{code:'failed-precondition'});
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const event={deviceId:'auto-collector',notificationKey:'entry',sourcePackage:'bank.test',receivedAt:Date.now(),amount:order.transferAmount,senderName:'',nonce:'test-nonce'};
  await db.doc('bank/topup/collectorDevices/'+event.deviceId).set({uid:checker,status:'active',allowedPackages:[event.sourcePackage],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
  for (const [delta,reason] of [[-5,'notification_expired'],[5,'notification_clock_skew']]) {
    const timed = {...event,receivedAt:Date.now()+delta*3600000};
    await assert.rejects(call(ingestDepositNotificationV2,checker,{event:timed}),
      {code:'failed-precondition',details:{reason}});
  }
  // Same signed notification, registered device and collector claim after a role change.
  const profile = db.doc('users/'+checker);
  for (const role of ['admin2','admin3','member','teacher','booth_rep']) {
    await profile.update({role});
    await assert.rejects(call(ingestDepositNotificationV2,checker,{event}),{code:'permission-denied'});
  }
  await profile.update({role:'deposit_checker',status:'suspended'});
  await assert.rejects(call(ingestDepositNotificationV2,checker,{event}),{code:'permission-denied'});
  await profile.update({status:'active'});
  await assert.rejects(ingestDepositNotificationV2.run({auth:{uid:checker,token:{}},data:{event}}),{code:'permission-denied'});
  assert.equal((await db.doc('users/'+member).get()).get('balance'),0);
  assert.equal((await call(ingestDepositNotificationV2,checker,{event})).state,'paid');
  assert.equal((await call(ingestDepositNotificationV2,checker,{event})).state,'duplicate');
  assert.equal((await db.doc('users/'+member).get()).get('balance'),1000);
});

test('a credited amount can be reissued immediately without attributing old notifications', async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const checker = 'collector-reuse', first = 'first-reuse', second = 'second-reuse';
  await Promise.all([checker, first, second].map(uid =>
    db.doc('users/'+uid).set({role:uid===checker?'deposit_checker':'member',status:'active',balance:0})));
  await db.doc('info/site').set({autoTopupEnabled:true});
  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
  await db.doc('bank/topup/collectorDevices/reuse-test').set({
    uid:checker, status:'active', allowedPackages:['bank.test'],
    publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')
  });
  const call = (fn,uid,data) => fn.run({auth:{uid,token:{collector:uid===checker}},data});
  const issue = uid => call(createTopUpOrderV2,uid,{packageQuantities:{5000:1}});
  const order = await issue(first);
  const send = (key,receivedAt) => {
    const event={deviceId:'reuse-test',notificationKey:key,sourcePackage:'bank.test',receivedAt,amount:order.transferAmount,senderName:'',nonce:key};
    event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
    return call(ingestDepositNotificationV2,checker,{event});
  };
  const firstReceivedAt = Date.now();
  assert.equal((await send('first-deposit',firstReceivedAt)).state,'paid');
  const locks = db.collection('bank/topup/topupAmountLocks');
  const lock = locks.doc(String(order.transferAmount));
  assert.equal((await lock.get()).get('state'),'paid');
  const batch = db.batch();
  for (let amount=4970;amount<5000;amount++) {
    if (amount !== order.transferAmount) batch.set(locks.doc(String(amount)),{
      state:'reserved',reuseAfter:new Date(Date.now()+600000)
    });
  }
  await batch.commit();
  const next = await issue(second);
  assert.equal(next.transferAmount,order.transferAmount);
  assert.equal((await send('first-deposit',firstReceivedAt)).state,'duplicate');
  assert.equal((await send('delayed-old-notification',firstReceivedAt)).reason,'received_before_order');
  assert.equal((await db.doc('users/'+second).get()).get('balance'),0);
  assert.equal((await send('second-deposit',Date.now())).state,'paid');
  assert.equal((await db.doc('users/'+second).get()).get('balance'),5000);
});

test('registered phones share one credit, reused amounts require independent review', async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  const db = getFirestore();
  const admin = 'multi-admin', checker = 'multi-checker', member = 'multi-member', next = 'multi-next';
  for (const [uid,role] of [[admin,'admin1'],[checker,'deposit_checker'],[member,'member'],[next,'member']])
    await db.doc('users/'+uid).set({role,status:'active',balance:0});
  await db.doc('info/site').set({autoTopupEnabled:true});
  const call = (fn,uid,data) => fn.run({auth:{uid,token:{collector:true}},data});
  const issue = uid => call(createTopUpOrderV2,uid,{packageQuantities:{10000:1}});
  const order = await issue(member);
  // Force a single remaining slot so reuse is deterministic under random assignment.
  const busy=db.batch();
  for(let n=9970;n<10000;n++) if(n!==order.transferAmount)
    busy.set(db.doc('bank/topup/topupAmountLocks/'+n),{state:'reserved',expiresAt:new Date(Date.now()+600000)});
  await busy.commit();
  const phones = [];
  for (const uid of [admin,checker,admin]) {
    const {publicKey,privateKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const deviceId = 'phone-' + phones.length;
    await db.doc('bank/topup/collectorDevices/'+deviceId).set({
      uid, status:'active', allowedPackages:['bank.test'],
      publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64'),
    });
    phones.push((key,receivedAt=Date.now()) => {
      const event={deviceId,notificationKey:key,sourcePackage:'bank.test',receivedAt,amount:order.transferAmount,senderName:'테스트',nonce:key};
      event.signature = sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
      return call(ingestDepositNotificationV2,uid,{event,collectorUid:uid});
    });
  }
  const receivedAt = Date.now();
  const results = await Promise.all(phones.map((send,i)=>send('local-id-'+i,receivedAt+i)));
  assert.deepEqual(results.map(r=>r.state).sort(),['duplicate','duplicate','paid']);
  assert.equal(new Set(results.map(r=>r.eventId)).size,1);
  const count = async (path,field,id) => (await db.collection(path).where(field,'==',id).get()).size;
  assert.equal(await count('bank/topup/depositEvents','orderId',order.orderId),1);
  assert.equal(await count('bank/ledger/transactions','topUpOrderId',order.orderId),1);
  assert.equal((await db.doc('users/'+member).get()).get('balance'),10000);
  const second = await issue(next);
  assert.equal(second.transferAmount,order.transferAmount);
  for (let i=0;i<phones.length;i++) assert.equal((await phones[i]('local-id-'+i,receivedAt+i)).state,'duplicate');
  const late = await Promise.all(phones.map((send,i)=>send('late-'+i)));
  assert.equal(late.filter(r=>r.reason==='possible_duplicate').length,1);
  assert.equal(new Set(late.map(r=>r.eventId)).size,1);
  assert.equal((await db.doc('users/'+next).get()).get('balance'),0);
  const reviewId = late[0].eventId;
  await assert.rejects(call(confirmTopUpOrderV2,admin,{orderId:second.orderId,confirmedAmount:second.transferAmount}),{code:'failed-precondition'});
  await assert.rejects(call(resolveTopUpReviewV2,checker,{eventId:reviewId}),{code:'failed-precondition'});
  await assert.rejects(call(resolveTopUpReviewV2,admin,{eventId:reviewId,decision:'duplicate'}),{code:'invalid-argument'});
  for (let i=0;i<2;i++) assert.equal((await call(resolveTopUpReviewV2,admin,{duplicateEventId:reviewId,decision:'duplicate'})).state,'duplicate');
  assert.equal((await db.doc('users/'+next).get()).get('balance'),0);
  const fresh = await phones[0]('real-second');
  assert.equal(fresh.reason,'possible_duplicate');
  const review = {eventId:fresh.eventId,decision:'distinct'};
  const paid = await Promise.all([call(resolveTopUpReviewV2,admin,review),call(resolveTopUpReviewV2,checker,review)]);
  assert.deepEqual(paid.map(r=>r.state).sort(),['already_confirmed','paid']);
  assert.equal(await count('bank/ledger/transactions','topUpOrderId',second.orderId),1);
  assert.equal((await db.doc('users/'+next).get()).get('balance'),10000);
  const third = await issue(member);
  assert.equal((await call(confirmTopUpOrderV2,admin,{orderId:third.orderId,confirmedAmount:third.transferAmount})).state,'paid');
  const uncertain=await phones[1]('late-manual');
  assert.equal(uncertain.reason,'additional_deposit');
  await call(resolveTopUpReviewV2,admin,{decision:'close',reviewEventId:uncertain.eventId,reason:'matched manual payment'});
  const fourth = await issue(next);
  assert.equal(fourth.transferAmount,order.transferAmount);
  assert.equal((await phones[0]('new-after-manual')).reason,'possible_duplicate');
  assert.equal((await db.doc('users/'+next).get()).get('balance'),10000);
});

test('registered grade 1 and legacy admin devices can auto-credit, revoked devices cannot',async()=>{
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid='collector-admin', buyer='admin-buyer';
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const device=db.doc('bank/topup/collectorDevices/admin-phone');
  await device.set({uid,status:'disabled',allowedPackages:['bank.test'],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  await db.doc('users/'+buyer).set({role:'member',status:'active',balance:0});
  for(const [role,amount] of [['admin1',2000],['admin',3000]]){
    await db.doc('users/'+uid).set({role,status:'active'});
    const order=await createTopUpOrderV2.run({auth:{uid:buyer,token:{}},data:{packageQuantities:{1000:amount/1000}}});
    const event={deviceId:'admin-phone',notificationKey:role,sourcePackage:'bank.test',receivedAt:Date.now(),amount:order.transferAmount,senderName:'',nonce:role};
    event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
    const send=()=>ingestDepositNotificationV2.run({auth:{uid,token:{collector:true}},data:{event}});
    await assert.rejects(send(),{code:'permission-denied'});
    await device.update({status:'active'});
    if (role==='admin1') {
      const site=db.doc('info/site');
      await site.update({systemOpen:false});
      const held=await send();
      assert.equal(held.reason,'system_closed');
      assert.equal((await db.doc('users/'+buyer).get()).get('balance'),0);
      const review=()=>resolveTopUpReviewV2.run({auth:{uid,token:{}},data:{eventId:held.eventId}});
      await assert.rejects(review(),{code:'failed-precondition'});
      await site.update({systemOpen:true,topupEnabled:false});
      await assert.rejects(review(),{code:'failed-precondition'});
      assert.equal((await db.doc('users/'+buyer).get()).get('balance'),0);
      await site.update({topupEnabled:true});
      assert.equal((await review()).state,'paid');
      assert.equal((await review()).state,'already_confirmed');
    } else {
      const site=db.doc('info/site');
      await site.update({autoTopupEnabled:false});
      try {
        await assert.rejects(extendTopUpOrderV2.run({auth:{uid:buyer,token:{}},data:{orderId:order.orderId}}),{code:'failed-precondition'});
        const held=await send();
        assert.equal(held.reason,'topup_paused');
        assert.equal((await db.doc('users/'+buyer).get()).get('balance'),2000);
        assert.equal((await send()).state,'duplicate');
        const review=()=>resolveTopUpReviewV2.run({auth:{uid,token:{}},data:{eventId:held.eventId}});
        assert.equal((await review()).state,'paid');
        assert.equal((await review()).state,'already_confirmed');
      } finally { await site.update({autoTopupEnabled:true}); }
    }
    await device.update({status:'disabled'});
  }
  assert.equal((await db.doc('users/'+buyer).get()).get('balance'),5000);
});

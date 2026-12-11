import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createTopUpOrderV2,extendTopUpOrderV2,ingestDepositNotificationV2} from '../bank/index.js';

test('one minute to deposit, one owner extension, signed notification credits once',async()=>{
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  const db=getFirestore(), member='deposit-window-member', other='deposit-window-other', checker='deposit-window-checker';
  for (const uid of [member,other,checker]) await db.doc('users/'+uid).set({role:uid===checker?'deposit_checker':'member',status:'active',balance:0});
  await db.doc('info/site').set({autoTopupEnabled:true,topupOrderExpirySeconds:600});
  const call=(fn,uid,data)=>fn.run({auth:{uid,token:{collector:uid===checker}},data});
  const start=Date.now();
  const order=await call(createTopUpOrderV2,member,{packageQuantities:{1000:1}});
  assert.ok(order.expiresAt>=start+60000 && order.expiresAt<=Date.now()+60000);
  const input={orderId:order.orderId};
  await assert.rejects(call(extendTopUpOrderV2,other,input),{code:'permission-denied'});
  assert.equal((await call(extendTopUpOrderV2,member,input)).expiresAt,order.expiresAt+60000);
  await assert.rejects(call(extendTopUpOrderV2,member,input),{code:'failed-precondition'});
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const event={deviceId:'auto-collector',notificationKey:'entry',sourcePackage:'bank.test',receivedAt:Date.now(),amount:order.transferAmount,senderName:'',nonce:'test-nonce'};
  await db.doc('bank/topup/collectorDevices/'+event.deviceId).set({uid:checker,status:'active',allowedPackages:[event.sourcePackage],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
  // Same signed notification, registered device and collector claim after a role change.
  const profile = db.doc('users/'+checker);
  for (const role of ['admin1','admin','admin2','admin3','member','teacher','booth_rep']) {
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

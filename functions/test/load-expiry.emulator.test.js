import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import webpush from 'web-push';
import {createTopUpOrderV2,extendTopUpOrderV2,claimQueuedTopUpOrderV2,expireStaleTopUpRequests,
  ingestDepositNotificationV2,processOrderPayment} from '../bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '',/^(127\.0\.0\.1|localhost):/);
assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore();
const run=(fn,uid,data={})=>fn.run({auth:{uid,token:{auth_time:1,collector:uid==='load-checker'}},data});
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
test('expiry notifies once, reuses immediately, and a late sender cannot credit a new account',async t=>{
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
  assert.equal(first.transferAmount,next.transferAmount);
  await expireStaleTopUpRequests.run({});
  await expireStaleTopUpRequests.run({});
  assert.equal(sent.length,1);
  assert.equal(sent[0].topupExpired,true);
  assert.equal(sent[0].uid,a);
  assert.equal((await order(first.orderId).get()).get('status'),'expired');
  assert.equal((await slot(next.transferAmount).get()).get('orderId'),next.orderId);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const event={deviceId:'expiry-device',notificationKey:'timestamp',sourcePackage:'bank.test',receivedAt:Date.now(),amount:next.transferAmount,senderName:a,nonce:randomUUID()};
  await db.doc('bank/topup/collectorDevices/'+event.deviceId).set({uid:'load-checker',status:'active',allowedPackages:['bank.test'],publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
  assert.equal((await run(ingestDepositNotificationV2,'load-checker',{event})).reason,'reused_amount');
  for(const uid of [a,b])assert.equal((await user(uid).get()).get('balance'),0);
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
  const status=await Promise.allSettled([...ids,ids[0]].map(pay));
  assert.equal(status.filter(item=>item.status==='rejected').length,1);
  assert.equal(status[5].reason.code,'failed-precondition');
  assert.equal(status[0].value.transactionId,status.at(-1).value.transactionId);
  assert.equal((await user(shop).get()).get('balance'),1100);
  const tickets=await db.collection('reservation/'+booth+'/tickets').get();
  assert.equal(tickets.size,11);
  assert.equal(new Set(tickets.docs.map(d=>d.get('number'))).size,11);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createTopUpOrderV2,extendTopUpOrderV2,ingestDepositNotificationV2} from '../index.js';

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
  assert.equal((await call(ingestDepositNotificationV2,checker,{event})).state,'paid');
  assert.equal((await call(ingestDepositNotificationV2,checker,{event})).state,'duplicate');
  assert.equal((await db.doc('users/'+member).get()).get('balance'),1000);
});

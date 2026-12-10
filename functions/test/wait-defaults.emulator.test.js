import assert from 'node:assert/strict';
import test from 'node:test';
import {getFirestore} from 'firebase-admin/firestore';
import {waitAlertSettings} from '../bank/index.js';
import {preference} from '../bank/wait-policy.js';

test('새 계정의 알림 기본값과 기기 연결, 끄기, 재로그인, 다시 켜기', async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):/);
  const db=getFirestore(), uid='test-wait-default';
  await db.doc('users/'+uid).set({status:'active',role:'member'});
  const call=data=>waitAlertSettings.run({auth:{uid,token:{}},data});
  const ref=db.doc('reservation/_alerts/waitAlertSettings/'+uid);
  const devices=db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid);
  const subscription={endpoint:'https://fcm.googleapis.com/test/default-device',
    keys:{p256dh:'a'.repeat(87),auth:'b'.repeat(22)}};
  const connect={action:'connect',uid,subscription};
  assert.equal((await call({action:'read'})).settings.enabled,true);
  assert.equal((await devices.get()).size,0);
  assert.deepEqual(await call(connect),{connected:true});
  await call(connect);
  assert.equal((await devices.get()).size,1);
  await ref.update({booths:{council:{enabled:true,extra:[5]}}});
  await call({action:'save',enabled:false,extra:[8]});
  assert.equal((await call({action:'read'})).settings.enabled,false);
  assert.equal(preference((await ref.get()).data(),'council').enabled,false);
  assert.deepEqual(await call(connect),{connected:false});
  await call({action:'save',enabled:true,extra:[8]});
  assert.deepEqual(await call(connect),{connected:true});
  assert.deepEqual(preference((await ref.get()).data(),'council'),{enabled:true,extra:[5]});
  await assert.rejects(call({...connect,uid:'different'}),{code:'failed-precondition'});
});

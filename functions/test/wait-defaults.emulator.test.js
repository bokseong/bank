import assert from 'node:assert/strict';
import test from 'node:test';
import {getFirestore} from 'firebase-admin/firestore';
import {createHash} from 'node:crypto';
import {waitAlertSettings,waitPreferencesChanged} from '../bank/index.js';
import {preference} from '../bank/wait-policy.js';

test('새 계정의 알림 기본값과 기기 연결, 끄기, 재로그인, 다시 켜기', async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):/);
  const db=getFirestore(), uid='test-wait-default';
  await db.doc('users/'+uid).set({status:'active',role:'member'});
  const call=data=>waitAlertSettings.run({auth:{uid,token:{email_verified:true,}},data});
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
  await assert.rejects(call({action:'save',uid:'different',enabled:false}),{code:'failed-precondition'});
  assert.equal((await ref.get()).get('enabled'),true);
});

test('보류 중 설정 변경은 내 차례 알림을 소진하지 않고 복귀 시 한 번만 생성한다',async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):/);
  const db=getFirestore(), uid='test-held-alert', boothId='test-held-booth', id='held-ticket';
  const ticket=db.doc('reservation/'+boothId+'/tickets/'+id);
  await ticket.set({uid,number:1,status:'held'});
  await db.doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:true});
  const key=createHash('sha256').update(JSON.stringify([boothId,id])).digest('hex');
  const deliveries=db.collection('reservation/_alerts/waitAlertProgress/'+key+'/waitDeliveries');
  const refresh=()=>waitPreferencesChanged.run({params:{uid}});
  await refresh();
  assert.equal((await deliveries.get()).size,0);
  await ticket.update({status:'preparing'});
  await refresh();
  await refresh();
  assert.deepEqual((await deliveries.get()).docs.map(d=>d.get('threshold')),[0]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk} from '../bank/index.js';

// 현장 QR 결제 켜기·끄기: 1관리자는 모든 부스, 부스 관리자는 부스 모드로 들어간 자기 부스, 2급은 설정 변경 불가.
test('on-site QR settings are limited to each staff member\'s own booth', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
  const db = getFirestore();
  await db.doc('info/booths/items/qr-mine').set({managerUids:['qr-rep'],floor:2,roomId:'c1-2'});
  await db.doc('info/booths/items/qr-other').set({managerUids:[],floor:2,roomId:'c1-3'});
  await db.doc('users/qr-field').set({role:'field_admin',status:'active',workBooth:'qr-mine'});
  await db.doc('users/qr-rep').set({role:'booth_rep',status:'active',boothSession:{boothId:'qr-mine',authTime:7}});
  await db.doc('users/qr-admin').set({role:'admin1',status:'active'});
  const run = (uid, boothId, enabled, authTime = 7) => festivalDesk.run({auth:{uid,token:{email_verified:true,auth_time:authTime}},data:{action:'setOnsiteQrEnabled',boothId,enabled}});
  await assert.rejects(run('qr-field','qr-mine',false),{code:'permission-denied'});
  await assert.rejects(run('qr-field','qr-other',false),{code:'permission-denied'});
  await assert.rejects(run('qr-field','council',false),{code:'permission-denied'});
  assert.deepEqual(await run('qr-admin','council',false),{enabled:false});
  assert.deepEqual(await run('qr-rep','qr-mine',true),{enabled:true});
  await assert.rejects(run('qr-rep','qr-other',false),{code:'permission-denied'});
  await assert.rejects(run('qr-rep','qr-mine',false,8),{code:'permission-denied'});
  assert.deepEqual(await run('qr-admin','qr-other',false),{enabled:false});
  assert.equal((await db.doc('info/booths/items/qr-other').get()).get('onsiteQrEnabled'),false);
});

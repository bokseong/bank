// Run in fresh demo-festival-bank Firestore and RTDB emulators only.
// 400 active members, with 100 concurrent top-ups per wave.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {initializeApp as initAdmin} from 'firebase-admin/app';
import {getFirestore as getAdminDb} from 'firebase-admin/firestore';
import {initializeApp, deleteApp} from 'firebase/app';
import {connectFirestoreEmulator, getFirestore, doc, onSnapshot, terminate} from 'firebase/firestore';
import {watchMember} from '../../frontend/js/app/memberStream.js';

const projectId = 'demo-festival-bank';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
for (const host of [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_DATABASE_EMULATOR_HOST])
  assert.match(host ?? '', /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const {initialMemberView, adjustUserBalance} = await import('../../functions/bank/index.js');
const db = getAdminDb(initAdmin({projectId}, 'stream-load'));
const count = 400, concurrency = 100;
const token = {email_verified:true, auth_time:Math.floor(Date.now()/1000)};
const users = Array.from({length:count}, (_,i) => ({uid:'load-member-'+i, id:String(1000+i)}));
const times = values => {
  const sorted = values.slice().sort((a,b)=>a-b);
  return {count:sorted.length,p50:sorted[Math.ceil(sorted.length*.5)-1],
    p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};
};
const errors = [];
async function until(ready) {
  const deadline = performance.now()+65000;
  while (!ready()) {
    if (errors.length) throw errors[0];
    assert.ok(performance.now()<deadline,'Timed out waiting for confirmed snapshots');
    await wait(50);
  }
}
try {
  const site = db.doc('info/site');
  assert.equal((await site.get()).exists,false,'Requires an empty emulator');
  await site.create({systemOpen:true,topupEnabled:true});
  await db.doc('users/load-manager').create({uid:'load-manager',role:'admin1',status:'active',balance:0});
  for (let i=0;i<count;i+=200) {
    const batch = db.batch();
    for (const u of users.slice(i,i+200)) {
      batch.create(db.doc('users/_directory/profileIds/'+u.uid), {profileId:u.id});
      batch.create(db.doc('users/'+u.id), {uid:u.uid,role:'member',status:'active',balance:0});
      u.app = initializeApp({projectId,apiKey:'demo'},u.uid);
      u.client = getFirestore(u.app);
      connectFirestoreEmulator(u.client,host,Number(port),{mockUserToken:{sub:u.uid,...token}});
    }
    await batch.commit();
  }
  const start = performance.now();
  for (const u of users) {
    u.stream = watchMember(u.client, u.uid, {
      doc, onSnapshot,
      bootstrap:()=>initialMemberView.run({auth:{uid:u.uid,token},data:{}}),
    }, (profile, config) => {
      if (profile.data()?.uid!==u.uid || !config?.data()?.systemOpen) {
        errors.push(Error('Profile or site mismatch'));
        return;
      }
      const now = performance.now();
      u.first ??= Math.round(now-start);
      if (profile.ref && config.ref) u.live ??= Math.round(now-start);
      u.balance = profile.data().balance;
      if (u.balance===1000) u.reflected ??= Math.round(now-u.sent);
    }, err=>errors.push(err));
  }
  await until(()=>users.every(u=>u.first!=null));
  for (let i=0;i<count;i+=concurrency) {
    await Promise.all(users.slice(i,i+concurrency).map(async u=>{
      u.sent = performance.now();
      const result = await adjustUserBalance.run({auth:{uid:'load-manager',token},
        data:{uid:u.uid,operationId:randomUUID(),amount:1000,memo:'local test'}});
      assert.ok(result.transactionId);
    }));
  }
  await until(()=>users.every(u=>u.live!=null && u.balance===1000));
  assert.equal(errors.length,0);
  assert.equal((await db.collection('bank/ledger/transactions').get()).size,count);
  console.log(JSON.stringify({concurrency,firstMs:times(users.map(u=>u.first)),
    liveMs:times(users.map(u=>u.live)),balanceMs:times(users.map(u=>u.reflected))}));
} finally {
  for (const u of users) u.stream?.stop();
  await Promise.all(users.filter(u=>u.app).map(async u=>{
    if (u.client) await terminate(u.client);
    await deleteApp(u.app);
  }));
  await db.terminate();
}

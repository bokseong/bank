// Run in fresh demo-festival-bank Firestore and RTDB emulators only.
// 400 active members, with 100 concurrent top-ups per wave.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {setTimeout as wait} from 'node:timers/promises';
import {initializeApp} from 'firebase/app';
import {connectFirestoreEmulator, getFirestore, doc, onSnapshot} from 'firebase/firestore';
import {watchMember} from '../../frontend/js/app/memberStream.js';

const projectId = 'demo-festival-bank';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
for (const host of [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_DATABASE_EMULATOR_HOST])
  assert.match(host ?? '', /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const count = 400, concurrency = 100;
const token = {email_verified:true, auth_time:Math.floor(Date.now()/1000)};
const clients = 4;
const users = Array.from({length:count}, (_,i) => ({uid:'load-member-'+i, id:String(1000+i)}));
const times = values => {
  const sorted = values.slice().sort((a,b)=>a-b);
  return {count:sorted.length,p50:sorted[Math.ceil(sorted.length*.5)-1],
    p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};
};
// SDK setup can block a Node event loop. Keep it off the callable server,
// and measure actual server snapshots separately from the first verified view.
if (!isMainThread) {
  const members = new Map();
  for (const uid of workerData) {
    const app = initializeApp({projectId,apiKey:'demo'},uid);
    const client = getFirestore(app);
    connectFirestoreEmulator(client,host,Number(port),{mockUserToken:{sub:uid,...token}});
    members.set(uid, {app,client});
  }
  parentPort.on('message', async ({action, uid, view}) => {
    if (action==='view') {
      members.get(uid).resolve(view);
    } else if (action==='start') {
      for (const [key,u] of members) {
        u.stream = watchMember(u.client, key, {
          doc, onSnapshot,
          bootstrap:data=>new Promise(resolve=>{
            u.resolve = resolve;
            parentPort.postMessage({action:'read',uid:key,data});
          }),
        }, (profile,config)=>{
          assert.equal(profile.data()?.uid,key);
          assert.equal(config?.data()?.systemOpen,true);
          parentPort.postMessage({action:'snapshot',uid:key,live:Boolean(profile.ref && config.ref),
            balance:profile.data().balance, version:profile.data().balanceVersion ?? 0,
            transaction:profile.data().lastTransactionId, at:performance.now()});
        }, error=>parentPort.postMessage({action:'error',message:error.message}));
      }
    }
  });
  parentPort.postMessage({action:'ready'});
} else {
  await run();
}

async function run() {
  const {initializeApp:initAdmin} = await import('firebase-admin/app');
  const {getFirestore:getAdminDb} = await import('firebase-admin/firestore');
  const {initialMemberView, adjustUserBalance} = await import('../../functions/bank/index.js');
  const db = getAdminDb(initAdmin({projectId}, 'stream-load'));
  const byUid = new Map(users.map(u=>[u.uid,u]));
  const workers = [], errors = [];
  let ready = 0, start;
  async function until(done) {
    const deadline = performance.now()+65000;
    while (!done()) {
      if (errors.length) throw errors[0];
      assert.ok(performance.now()<deadline,'Timed out waiting for confirmed snapshots');
      await wait(20);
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
      }
      await batch.commit();
    }
    for (let i=0;i<clients;i++) {
      // Each wave of 100 is split evenly across the four client threads.
      const ids = users.filter((_,j)=>j%clients===i).map(u=>u.uid);
      const worker = new Worker(new URL(import.meta.url),{workerData:ids});
      workers.push(worker);
      worker.on('error',err=>errors.push(err));
      worker.on('message',({action,uid,live,balance,version,transaction,at,message,data})=>{
        if (action==='ready') { ready++; return; }
        if (action==='error') { errors.push(Error(message)); return; }
        const u = byUid.get(uid);
        if (action==='read') {
          initialMemberView.run({auth:{uid,token},data:data ?? {}})
            .then(view=>worker.postMessage({action:'view',uid,view}))
            .catch(err=>errors.push(err));
        } else if (action==='snapshot') {
          u.first ??= Math.round(at-start);
          if (live) u.live ??= Math.round(at-start);
          if (version < (u.version ?? 0)) errors.push(Error('Balance moved backwards'));
          u.version = version;
          u.transaction = transaction;
          u.balance = balance;
          if (balance===1000) u.reflected ??= Math.round(at-u.sent);
        }
      });
    }
    await until(()=>ready===clients);
    start = performance.now();
    for (const worker of workers) worker.postMessage({action:'start'});
    await until(()=>users.every(u=>u.first!=null));
    const waves = [];
    for (let i=0;i<count;i+=concurrency) {
      const group = users.slice(i,i+concurrency);
      await Promise.all(group.map(async u=>{
        u.sent = performance.now();
        const result = await adjustUserBalance.run({auth:{uid:'load-manager',token},
          data:{uid:u.uid,operationId:randomUUID(),amount:1000,memo:'local test'}});
        u.paid = Math.round(performance.now()-u.sent);
        assert.ok(result.transactionId);
        u.receipt = result.transactionId;
      }));
      waves.push(times(group.map(u=>u.paid)).p95);
    }
    await until(()=>users.every(u=>u.live!=null && u.balance===1000));
    assert.equal((await db.collection('bank/ledger/transactions').get()).size,count);
    for (const u of users) {
      assert.equal(u.version,1);
      assert.equal(u.transaction,u.receipt);
    }
    assert.equal(errors.length,0);
    console.log(JSON.stringify({clients,concurrency,waveP95Ms:waves,firstMs:times(users.map(u=>u.first)),
      liveMs:times(users.map(u=>u.live)),creditResponseMs:times(users.map(u=>u.paid)),
      balanceMs:times(users.map(u=>u.reflected))}));
  } finally {
    await Promise.all(workers.map(worker=>worker.terminate()));
    await db.terminate();
  }
}

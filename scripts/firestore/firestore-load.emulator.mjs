import {initializeApp} from 'firebase-admin/app';
import assert from 'node:assert/strict';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {processOrderPayment} from '../../functions/bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
const db = getFirestore(initializeApp({projectId:process.env.GCLOUD_PROJECT}, 'load-test'));
const batch = db.batch();
for (let i = 0; i < 300; i++) {
  batch.set(db.doc('users/load-' + i), {name:'Test member '+i, balance:100, role:'member', status:'active'});
}
for (let i = 0; i < 5; i++) {
  batch.set(db.doc('users/shop-' + i), {balance:0, role:'settlement', systemMerchant:true, status:'active'});
  batch.set(db.doc('info/booths/items/shop-' + i), {name:'Test booth', merchantUid:'shop-' + i});
}
for (let i = 0; i < 15; i++) {
  batch.set(db.doc('bank/checkout/orders/load-order-' + i), {shopUid:'shop-' + (i%5),
    festivalBoothId:'shop-' + (i%5), status:'pending', productName:'Test', amount:10,
    expiresAt:Timestamp.fromMillis(Date.now()+300000)});
}
await batch.commit();
const elapsed = [];
const results = await Promise.allSettled(Array.from({length:300}, async (_,i) => {
  const start = performance.now();
  if (i < 15) {
    await processOrderPayment.run({auth:{uid:'load-' + i,token:{auth_time:1}},data:{orderId:'load-order-' + i}});
  } else {
    assert.equal((await db.doc('users/load-' + i).get()).get('balance'),100);
  }
  elapsed.push(performance.now()-start);
}));
elapsed.sort((a,b)=>a-b);
const failed = results.filter(r=>r.status==='rejected');
console.log({completed:elapsed.length, errors:failed.length, p95Ms:Math.round(elapsed[Math.ceil(elapsed.length*0.95)-1])});
assert.deepEqual(failed.map(r=>r.reason.message),[]);
for (let i=0; i<15; i++) assert.equal((await db.doc('users/load-'+i).get()).get('balance'),90);
for (let i=0; i<5; i++) assert.equal((await db.doc('users/shop-'+i).get()).get('balance'),30);
assert.equal((await db.collection('bank/ledger/transactions').get()).size,15);
await db.terminate();

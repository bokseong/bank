import {initializeApp} from 'firebase-admin/app';
import assert from 'node:assert/strict';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {processOrderPayment} from '../../functions/bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
const db = getFirestore(initializeApp({projectId:process.env.GCLOUD_PROJECT}, 'load-test'));
const count = Number(process.argv[2] || 300);
assert.ok(Number.isInteger(count) && count >= 100 && count <= 500 && count % 100 === 0);
const payers = count / 20;
let batch = db.batch();
for (let i = 0; i < count; i++) {
  batch.set(db.doc('users/load-' + i), {name:'Test member '+i, balance:100, role:'member', status:'active'});
}
await batch.commit();
batch = db.batch();
batch.set(db.doc('info/site'), {systemOpen:true,paymentsEnabled:true});
for (let i = 0; i < 5; i++) {
  batch.set(db.doc('users/shop-' + i), {balance:0, role:'settlement', systemMerchant:true, status:'active'});
  batch.set(db.doc('info/booths/items/shop-' + i), {name:'Test booth', visible:true,products:[{name:'Test',price:10}], merchantUid:'shop-' + i});
}
for (let i = 0; i < payers; i++) {
  batch.set(db.doc('bank/checkout/orders/load-order-' + i), {shopUid:'shop-' + (i%5),
    festivalBoothId:'shop-' + (i%5), status:'pending', items:[{name:'Test',price:10,quantity:1}],productName:'Test', amount:10,
    expiresAt:Timestamp.fromMillis(Date.now()+300000)});
}
await batch.commit();
const elapsed = [], payments = [], reads = [], started = performance.now();
const results = await Promise.allSettled(Array.from({length:count}, async (_,i) => {
  const start = performance.now();
  if (i < payers) {
    await processOrderPayment.run({auth:{uid:'load-' + i,token:{email_verified:true,auth_time:1}},data:{orderId:'load-order-' + i}});
  } else {
    assert.equal((await db.doc('users/load-' + i).get()).get('balance'),100);
  }
  const ms = performance.now()-start;
  elapsed.push(ms);
  (i < payers ? payments : reads).push(ms);
}));
const totalMs = Math.round(performance.now()-started);
function stats(values) {
  values.sort((a,b)=>a-b);
  const percentile = p=>Math.round(values[Math.ceil(values.length*p)-1]);
  return {n:values.length,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),max:percentile(1),over1s:values.filter(v=>v>=1000).length};
}
const failed = results.filter(r=>r.status==='rejected');
console.log(JSON.stringify({count,totalMs,errors:failed.length,all:stats(elapsed),payments:stats(payments),reads:stats(reads)}));
assert.deepEqual(failed.map(r=>r.reason.message),[]);
for (let i=0; i<count; i++) assert.equal((await db.doc('users/load-'+i).get()).get('balance'),i<payers?90:100);
for (let i=0; i<5; i++) assert.equal((await db.doc('users/shop-'+i).get()).get('balance'),payers*10/5);
assert.equal((await db.collection('bank/ledger/transactions').get()).size,payers);
console.log('Verified member balances, booth balances and ledger count');
await db.terminate();

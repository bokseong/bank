import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';
import {
  adjustUserBalance,correctTopUp,createTopUpOrderV2,ingestDepositNotificationV2,
  confirmTopUpOrderV2,resolveTopUpReviewV2,listPendingTopUpOrdersV2,cancelTopUpRequestV2,
  deleteOwnProfile,createPaymentReversalRequest,festivalDesk,processOrderPayment
} from '../bank/index.js';
import {reconcile} from '../bank/reconciliation.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
for(const host of [process.env.FIRESTORE_EMULATOR_HOST,process.env.FIREBASE_DATABASE_EMULATOR_HOST])
  assert.match(host || '',/^(127\.0\.0\.1|localhost):/);
const db=getFirestore(), site=db.doc('info/site'), ledger=db.collection('bank/ledger/transactions');
const orders=db.collection('bank/topup/topUpOrders'), events=db.collection('bank/topup/depositEvents');
const user=uid=>db.doc('users/'+uid);
const admin='fix-admin', checker='fix-checker', member='fix-member', other='fix-other';
const run=(fn,uid,data={})=>fn.run({auth:{uid,token:{email_verified:true,auth_time:Math.floor(Date.now()/1000),collector:uid===checker}},data});
const credit=(uid,amount)=>run(adjustUserBalance,admin,{uid,amount,operationId:randomUUID(),memo:'cash'});
const protect=uid=>run(deleteOwnProfile,uid,{});
const list=data=>run(listPendingTopUpOrdersV2,checker,data);
const mark=(reviewEventId,decision,uid=admin)=>run(resolveTopUpReviewV2,uid,{decision,reviewEventId,reason:'bank checked'});
const blocked={code:'failed-precondition'},denied={code:'permission-denied'};

test.before(async()=>{
  for (const [uid,role] of [[admin,'admin1'],[checker,'deposit_checker'],[member,'member'],[other,'member'],['fix-admin2','admin2']])
    await user(uid).set({uid,role,status:'active',name:'demo',balance:0});
  await site.set({systemOpen:true,paymentsEnabled:true,refundEnabled:true,topupEnabled:true,autoTopupEnabled:true,topupTestEnabled:true});
});
test.after(()=>getDatabase().goOffline());

test('one original charge, one correction, exact retries and no overdraft',async()=>{
  const {transactionId}=await credit(member,1000);
  const data={transactionId,uid:member,amount:400,reason:'duplicate payment'};
  const correct=(input={},uid=admin)=>run(correctTopUp,uid,{...data,...input});
  for (const uid of [member,checker,'fix-admin2']) await assert.rejects(correct({},uid),denied);
  await assert.rejects(correct({uid:other}),blocked);
  await assert.rejects(correct({reason:' '}),{code:'invalid-argument'});
  await assert.rejects(correct({amount:1001}),blocked);
  const [a,b]=await Promise.all([correct(),correct()]);
  assert.equal(a.transactionId,b.transactionId);
  assert.notEqual(a.alreadyProcessed,b.alreadyProcessed);
  await assert.rejects(correct({amount:500}),{code:'already-exists'});
  assert.equal((await user(member).get()).get('balance'),600);
  const original=(await ledger.doc(transactionId).get()).data(), debit=(await ledger.doc(a.transactionId).get()).data();
  assert.equal(original.amount,1000);
  assert.equal(debit.originalTransactionId,transactionId);
  assert.equal(debit.memo,data.reason);
  const report=reconcile({users:new Map([[member,{balance:600}]]),ledger:new Map([[transactionId,original],[a.transactionId,debit]]),
    orders:new Map(),checkouts:new Map(),topups:new Map(),deposits:new Map(),refunds:new Map()},Date.now());
  assert.deepEqual(report.counts,{});
  const next=await credit(other,900);
  await user(other).update({balance:899});
  await assert.rejects(correct({transactionId:next.transactionId,uid:other,amount:900}),blocked);
  assert.equal((await user(other).get()).get('balance'),899);
  await user(other).update({balance:900});
  await correct({transactionId:next.transactionId,uid:other,amount:900});
  assert.equal((await user(other).get()).get('balance'),0);
});

test('held deposits block withdrawal even without a legacy pointer; closing never credits',async()=>{
  const uid='fix-withdrawing',eventId='b'.repeat(64);
  await user(uid).set({uid,role:'member',balance:0,status:'active'});
  await orders.doc('fix-expired').set({uid,status:'expired',version:2,transferAmount:997,requestedPoints:1000});
  await events.doc(eventId).set({orderId:'fix-expired',state:'review_required',amount:997});
  await assert.rejects(protect(uid),blocked);
  await mark(eventId,'hold',checker);
  await assert.rejects(protect(uid),blocked);
  await assert.rejects(mark(eventId,'close',checker),denied);
  assert.equal((await mark(eventId,'close')).state,'closed_unpaid');
  await assert.rejects(run(resolveTopUpReviewV2,checker,{eventId}),blocked);
  assert.equal((await user(uid).get()).get('balance'),0);
  assert.equal((await protect(uid)).state,'deleted');
});

test('verified test orders survive a test switch change, stale cancelled orders never pay',async()=>{
  const first=await run(createTopUpOrderV2,other,{test:true});
  const confirm=o=>run(confirmTopUpOrderV2,checker,{orderId:o.orderId,confirmedAmount:o.transferAmount});
  await site.update({topupTestEnabled:false});
  await assert.rejects(run(createTopUpOrderV2,member,{test:true}),blocked);
  await assert.rejects(confirm(first),blocked);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const event={deviceId:'fix-collector',notificationKey:'one',sourcePackage:'bank.test',receivedAt:Date.now(),
    amount:first.transferAmount,senderName:'',nonce:randomUUID()};
  await db.doc('bank/topup/collectorDevices/'+event.deviceId).set({uid:checker,status:'active',allowedPackages:['bank.test'],
    publicKeySpki:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  event.signature=sign('sha256',Buffer.from(Object.values(event).join('|')),privateKey).toString('base64');
  const send=()=>run(ingestDepositNotificationV2,checker,{event});
  const paid=await send();
  assert.equal(paid.state,'paid');assert.equal((await send()).state,'duplicate');
  assert.equal((await user(other).get()).get('balance'),first.transferAmount);
  await run(correctTopUp,admin,{transactionId:paid.transactionId,uid:other,amount:first.transferAmount,reason:'return test points'});
  const second=await run(createTopUpOrderV2,other,{packageQuantities:{1000:1}});
  await run(cancelTopUpRequestV2,other,{orderId:second.orderId});
  assert.equal((await confirm(second)).state,'cancelled_unpaid');
  assert.equal((await user(other).get()).get('balance'),0);
});

test('missed pickup declines merged requests, undo restores them and timely requests survive archival',async()=>{
  const boothId='fix-booth', shop='fix-shop';
  await user(shop).set({uid:shop,role:'settlement',systemMerchant:true,balance:0,status:'active'});
  await db.doc('info/booths/items/'+boothId).set({merchantUid:shop,name:'test',visible:true,products:[{name:'pass',price:100}]});
  const jobs=db.collection('bank/ledger/cancellationRequests'), ids=[];
  for (let i=0;i<2;i++){
    const order=db.collection('bank/checkout/orders').doc();
    await order.set({status:'pending',shopUid:shop,festivalBoothId:boothId,amount:100,items:[{name:'pass',price:100,quantity:1}],
      expiresAt:Timestamp.fromMillis(Date.now()+60000)});
    const {transactionId}=await run(processOrderPayment,member,{orderId:order.id});
    await run(createPaymentReversalRequest,member,{transactionId,kind:'refund'});
    ids.push({id:transactionId,rowId:(await order.get()).get('waitRowId')});
  }
  const rowId=ids[0].rowId;
  assert.equal(rowId,ids[1].rowId);
  const desk=data=>run(festivalDesk,admin,{boothId,rowId,...data});
  await desk({action:'advance',next:'ready'});
  await desk({action:'advance',next:'no_show'});
  for(const {id} of ids) {
    assert.equal((await jobs.doc(id).get()).get('declineReason'),'no_show');
    assert.equal((await ledger.doc(id).get()).get('reservationStatus'),'no_show');
  }
  assert.equal((await desk({action:'refundInbox'})).rows.length,0);
  await assert.rejects(desk({action:'refund',saleId:ids[0].id}),blocked);
  await desk({action:'undo',status:'no_show'});
  assert.equal((await desk({action:'refundInbox'})).rows.length,2);
  await desk({action:'advance',next:'picked_up'});
  assert.equal((await desk({action:'refundInbox'})).rows.length,2);
  await desk({action:'undo',status:'picked_up'});
  assert.equal((await ledger.doc(ids[0].id).get()).get('pickupAt'),undefined);
  assert.equal((await user(shop).get()).get('balance'),200);
  await desk({action:'advance',next:'picked_up'});
  // Request at minute 9, approval at minute 11, after live ticket cleanup.
  const now=Date.now();
  for(const {id} of ids) {
    await ledger.doc(id).update({pickupAt:Timestamp.fromMillis(now-660000)});
    await jobs.doc(id).update({createdAt:Timestamp.fromMillis(now-120000)});
  }
  await db.doc('reservation/'+boothId+'/tickets/'+rowId).delete();
  const approve=()=>desk({action:'refund',saleId:ids[0].id});
  await Promise.all([approve(),approve()]);
  assert.equal((await user(shop).get()).get('balance'),100);
  assert.equal((await ledger.where('originalTransactionId','==',ids[0].id).get()).size,1);
  await jobs.doc(ids[1].id).update({createdAt:Timestamp.fromMillis(now-60000)});
  await assert.rejects(desk({action:'refund',saleId:ids[1].id}),blocked);
});

test('linked reviews surface first and both lists remain reachable past 100 records',async()=>{
  const batch=db.batch();
  const ids=[];
  for(let i=1;i<=105;i++){
    const id=i.toString(16).padStart(64,'1');
    ids.push(id);
    batch.set(events.doc(id),{state:'review_required',amount:100,reason:'no_pending_v2_amount',createdAt:new Date()});
    batch.set(orders.doc('page-'+i),{version:2,status:'pending',uid:member,requestedPoints:1000,transferAmount:999,createdAt:new Date()});
  }
  const last='f'.repeat(64);
  batch.set(events.doc(last),{state:'review_required',orderId:'page-105',amount:999,createdAt:new Date()});
  await batch.commit();
  let page=await list({});
  assert.ok(page.reviews.some(r=>r.id===last && r.order.id==='page-105'));
  const seen=new Set(), pending=new Set();
  for(let i=0;i<15;i++){
    page.reviews.forEach(r=>seen.add(r.id));
    page.orders.forEach(o=>pending.add(o.id));
    if (!page.reviewsNext && !page.ordersNext) break;
    page=await list({reviewsAfter:page.reviewsNext || '',ordersAfter:page.ordersNext || ''});
  }
  assert.ok(ids.every(id=>seen.has(id)));
  assert.equal([...pending].filter(id=>id.startsWith('page-')).length,105);
  await mark(ids[0],'hold',checker);
  await mark(ids[0],'close',checker);
  assert.equal((await events.doc(ids[0]).get()).get('state'),'closed_unpaid');
  const clean=db.batch();
  for(const [i,id] of ids.entries()){
    clean.delete(events.doc(id));clean.delete(orders.doc('page-'+(i+1)));
  }
  clean.delete(events.doc(last));await clean.commit();
});

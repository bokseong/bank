import {recordClientIssues,serviceReport,burstAllowed,checkServiceHealth,summarize} from '../bank/service-health.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';
import webpush from 'web-push';
import {listPaymentRecovery} from '../bank/index.js';
import {reconcile,checkOperations,scanLedger} from '../bank/reconciliation.js';

test('reconcile credits, net sales, pending holds, withdrawals and broken links',()=>{
  const now=Date.now();
  const data={
    users:new Map([['2101',{uid:'s',balance:600}],['m',{systemMerchant:true,balance:400}]]),
    ledger:new Map([['charge',{type:'topup',uid:'s',amount:1000,cashAmount:990,topUpOrderId:'t',depositEventId:'d'}],
      ['sale',{type:'payment',payerUid:'s',boothUid:'m',amount:400,orderId:'o'}],
      ['cash',{type:'adjustment',uid:'closed',amount:10}],['close',{type:'balance_forfeiture',uid:'closed',amount:-10}]]),
    orders:new Map([['o',{status:'paid',payerUid:'s',shopUid:'m',amount:400,transactionId:'sale'}],
      ['free',{status:'paid',amount:0}]]),checkouts:new Map(),
    topups:new Map([['t',{uid:'s',status:'paid',transferAmount:990,requestedPoints:1000,depositEventId:'d',transactionId:'charge'}]]),
    deposits:new Map([['d',{state:'paid',orderId:'t',amount:990,transactionId:'charge'}]]),refunds:new Map()
  };
  const check=()=>reconcile(data,now).counts;
  data.orders.set('zero',{status:'paid',payerUid:'s',shopUid:'m',transactionId:'receipt',amount:0,reservationId:'b-0001'});
  const free={type:'payment',payerUid:'s',boothUid:'m',amount:0,orderId:'zero',reservationId:'b-0001'};
  data.ledger.set('receipt',free);
  assert.equal(check().invalid,1);
  data.ledger.set('receipt',{...free,free:true});
  assert.deepEqual(check(),{});
  const hold={channel:'reservation',status:'processing',shopUid:'m',payerUid:'s',amount:400,createdAt:Timestamp.fromMillis(now)};
  data.refunds.set('sale',hold);
  data.users.get('m').balance=0;
  assert.deepEqual(check(),{});
  assert.equal(reconcile(data,now+610000).counts.delayedRefund,1);
  hold.status='approved';hold.reversalTransactionId='return';
  assert.ok(check().refund);
  data.ledger.set('return',{type:'refund',originalTransactionId:'sale',amount:400,payerUid:'s',boothUid:'m'});
  data.users.get('2101').balance=1000;
  assert.deepEqual(check(),{});
  data.users.get('2101').balance=998;
  data.users.get('m').balance=2;
  data.deposits.get('d').amount=989;
  data.orders.delete('o');
  assert.deepEqual(check(),{balance:1,merchant:1,topup:1,payment:1});
});

test('only subscribed active first-level admins get a deduplicated alert, balances stay unchanged',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const db=getFirestore(),rt=getDatabase(),root=rt.ref('internal/reconciliation');
  const sent=[];
  const original=webpush.sendNotification;
  webpush.sendNotification=async (sub,body)=>sent.push(JSON.parse(body));
  t.after(()=>{webpush.sendNotification=original;rt.goOffline();});
  const batch=db.batch();
  for (const [uid,role,status,enabled] of [['ops1','admin1','active',true],['ops2','admin2','active',true],
    ['ops3','admin1','suspended',true],['ops4','admin1','active',false]]){
    batch.set(db.doc('users/'+uid),{uid,role,status,balance:731});
    batch.set(db.doc('reservation/_alerts/waitAlertSettings/'+uid),{enabled});
    batch.set(db.doc('reservation/_alerts/waitPushDevices/'+uid),{uid,subscription:{endpoint:'https://fcm.googleapis.com/'+uid,keys:{auth:'a'.repeat(22),p256dh:'a'.repeat(87)}}});
  }
  await batch.commit();
  await root.remove();
  await checkOperations();
  await root.child('change').set('repeat');
  await checkOperations();
  assert.deepEqual(sent.map(x=>x.uid),['ops1']);
  assert.equal(sent[0].operations,true);
  const scan=uid=>listPaymentRecovery.run({auth:{uid,token:{email_verified:true,}},data:{scanNow:true}});
  await assert.rejects(scan('ops2'),{code:'permission-denied'});
  assert.ok((await scan('ops1')).health.checkedAt);
  await assert.rejects(scan('ops1'),{code:'resource-exhausted'});
  const partial=await scanLedger(db,Date.now()-60000);
  assert.equal(partial.mode,'incremental');
  assert.ok(partial.counts.balance>=4);
  const minute=Math.floor(Date.now()/60000);
  const service=rt.ref('internal/serviceHealth');
  await service.remove();
  await service.child('minutes/'+(minute-1)+'/processOrderPayment').set({total:15,errors:4});
  await service.child('minutes/'+(minute-70)+'/processOrderPayment').set({total:100});
  let calls=0;
  const notify=async()=>{calls++;return {failed:false};};
  await checkServiceHealth(db,notify);
  await checkServiceHealth(db,notify);
  assert.equal(calls,1);
  assert.equal((await service.child('report/stats/processOrderPayment/total').get()).val(),15);
  assert.equal((await service.child('minutes/'+(minute-70)).get()).exists(),false);
  await service.remove();
  const summary=uid=>listPaymentRecovery.run({auth:{uid,token:{email_verified:true,}},data:{summaryOnly:true}});
  await assert.rejects(summary('ops2'),{code:'permission-denied'});
  assert.ok((await summary('ops1')).health.counts.balance>=4);
  assert.equal((await db.doc('users/ops1').get()).get('balance'),731);
});

test('rate windows separate users and service health requires a sustained burst',()=>{
  assert.ok(burstAllowed('a',1,100));
  assert.ok(!burstAllowed('a',1,101));
  assert.ok(burstAllowed('b',1,101));
  assert.ok(burstAllowed('a',1,10100));
  assert.deepEqual(summarize([{qr:{total:5,slow:1,errors:1}}]).issues,[]);
  assert.deepEqual(summarize([{qr:{total:15,slow:6}}]).issues,['qr']);
});

test('service report separates limited calls from validated, coarse client diagnostics', async()=>{
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  const db=getFirestore(),rt=getDatabase();
  rt.goOnline();
  const root=rt.ref('internal/serviceHealth'),now=Date.now(),minute=Math.floor(now/60000);
  const row={minute,reason:'denied',area:'admin',message:'ignored'};
  await root.remove();
  await root.child('minutes/'+(minute-12)+'/updateUserAccess').set({total:8,limited:1});
  await root.child('clientIssues/'+(minute-2881)+'/admin/network').set(1);
  assert.equal(await recordClientIssues('diagnostics1',[row,row,{...row,reason:'invalid/path'}],now),true);
  assert.equal(await recordClientIssues('diagnostics1',[row],now),false);
  await checkServiceHealth(db,async()=>({failed:false}));
  const report=await serviceReport(now);
  assert.deepEqual(report.recent,[{at:minute*60000,area:'admin',reason:'denied',count:1}]);
  assert.equal(report.hour.updateUserAccess.limited,1);
  const login={minute,area:'auth',reason:'device:SEC-34',message:'private'};
  assert.equal(await recordClientIssues('diagnostics2',[login,login,
    ...['bad/path:SEC-34','device:SEC-34:private','device:PAY-41','token:SEC-00'].map(reason=>({...login,reason}))
  ],now),true);
  const saved=await root.child('clientIssues/'+minute+'/auth').get();
  assert.deepEqual(saved.val(),{'device:SEC-34':1});
  assert.ok((await serviceReport(now)).recent.some(r=>r.area==='auth' && r.reason==='device:SEC-34'));
  assert.equal((await root.child('clientIssues/'+(minute-2881)).get()).exists(),false);
  await root.remove();
});

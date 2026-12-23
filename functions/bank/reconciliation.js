import {tryIncident,incidentNotice} from './incidents.js';
import {isFreePayment} from './payment-audit.js';
import {createHash} from 'node:crypto';
import {getDatabase} from 'firebase-admin/database';
import {getFirestore} from 'firebase-admin/firestore';
import {alertAdministrators} from './wait-alerts.js';

const saleTypes=new Set(['payment','reservation_payment','external_payment']);
const paidEvents=new Set(['paid','manual_paid']);
const staleMs=10*60_000;
const day=86400_000;

// One snapshot includes both sides of a payment and in-flight council refund holds.
// Never change balances from a discrepancy report.
export function reconcile({users,ledger,orders,checkouts,topups,deposits,refunds},now,changed=null) {
  const accounts=new Map(), expected=new Map(), reversed=new Set(), corrected=new Set();
  const counts={}, examples=[];
  const issue=(kind,id)=>{
    counts[kind]=(counts[kind] || 0)+1;
    // Only ledger document IDs can be shown. Never expose payment URLs or credentials.
    if (examples.length<10 && ledger.has(id) && !examples.includes(id)) examples.push(id);
  };
  const stale=time=>!time?.toMillis || now-time.toMillis()>=staleMs;
  function add(uid,delta){
    if (typeof uid!=='string' || !uid) return issue('invalid');
    expected.set(uid,(expected.get(uid) || 0)+delta);
  }
  for (const [key,user] of users) {
    if (!user.role && user.balance===undefined) continue;
    const uid=user.uid || key;
    if (accounts.has(uid)) issue('invalid');
    accounts.set(uid,user);
  }
  for (const [id,row] of ledger) {
    const {type,amount,payerUid,boothUid}=row;
    if (!Number.isSafeInteger(amount) || (type==='balance_forfeiture' ? amount>=0 : type==='adjustment' ? amount===0 : amount<=0 && !isFreePayment(row))) {
      issue('invalid',id);continue;
    }
    if (saleTypes.has(type)) {
      add(payerUid,-amount);add(boothUid,amount);
      if(changed && !changed.has(id))continue;
      const source=row.checkoutId ? checkouts.get(row.checkoutId) : orders.get(row.orderId);
      if (type!=='external_payment' && (source?.status!=='paid' || source.transactionId!==id ||
          (row.reservationId && row.orderId && source.reservationId!==row.reservationId) ||
          source.amount!==amount || source.payerUid!==payerUid || (source.shopUid || source.merchantUid)!==boothUid)) issue('payment',id);
    } else if (type==='refund' || type==='cancellation') {
      const original=row.originalTransactionId, sale=ledger.get(original), request=refunds.get(original);
      if (!saleTypes.has(sale?.type) || sale.payerUid!==payerUid || sale.boothUid!==boothUid ||
          sale.amount!==amount || reversed.has(original) || request?.status!=='approved' || request.reversalTransactionId!==id) issue('refund',id);
      reversed.add(original);
      add(payerUid,amount);add(boothUid,-amount);
    } else if (type==='topup_correction') {
      const original=ledger.get(row.originalTransactionId);
      if (!['topup','adjustment'].includes(original?.type) || original.uid!==row.uid ||
          original.amount<amount || corrected.has(row.originalTransactionId)) issue('correction',id);
      corrected.add(row.originalTransactionId);
      add(row.uid,-amount);
    } else if (['adjustment','balance_forfeiture','topup'].includes(type)) {
      add(row.uid,amount);
      if (type!=='topup' || (changed && !changed.has(id))) continue;
      const order=topups.get(row.topUpOrderId), event=deposits.get(row.depositEventId);
      if (order?.status!=='paid' || order.transactionId!==id || order.uid!==row.uid || order.requestedPoints!==amount ||
          order.transferAmount!==row.cashAmount || order.depositEventId!==row.depositEventId ||
          !paidEvents.has(event?.state) || event.transactionId!==id || event.orderId!==row.topUpOrderId || event.amount!==row.cashAmount) issue('topup',id);
    } else issue('invalid',id);
  }
  for (const [id,job] of refunds) {
    if (!['processing','approved'].includes(job.status)) continue;
    const original=ledger.get(id);
    if (!saleTypes.has(original?.type) || original.amount!==job.amount || original.payerUid!==job.payerUid ||
        original.boothUid!==job.shopUid || (job.status==='approved' && !reversed.has(id))) issue('refund',id);
    if (job.status==='processing' && job.channel==='reservation') {
      if (Number.isSafeInteger(job.amount)) add(job.shopUid,-job.amount);
      if (stale(job.createdAt)) issue('delayedRefund',id);
    }
  }
  for (const [uid,user] of accounts) {
    const actual=user.balance, target=expected.get(uid) || 0;
    if (!Number.isSafeInteger(actual) || actual<0 || actual!==target)
      issue(user.systemMerchant || user.role==='settlement' ? 'merchant' : 'balance');
    expected.delete(uid);
  }
  // A withdrawn profile is absent and its final net must be zero.
  for (const net of expected.values()) if (net!==0) issue('missing');
  for (const [source,key] of [[orders,'orderId'],[checkouts,'checkoutId']]) {
    for (const [id,row] of source) {
      if (row.status!=='paid' || (source===orders && row.amount===0 && !row.transactionId && !row.reservationId)) continue;
      const entry=ledger.get(row.transactionId);
      if (!saleTypes.has(entry?.type) || entry[key]!==id) issue('payment',row.transactionId);
      if (source===checkouts && row.callbackState!=='delivered' && stale(row.paidAt)) issue('callback',row.transactionId);
    }
  }
  for (const [id,row] of topups) {
    const entry=ledger.get(row.transactionId);
    if (row.status==='paid' && (entry?.type!=='topup' || entry.topUpOrderId!==id)) issue('topup',row.transactionId);
  }
  for (const [id,row] of deposits) {
    const entry=ledger.get(row.transactionId);
    if (paidEvents.has(row.state) && (entry?.type!=='topup' || entry.depositEventId!==id)) issue('topup',row.transactionId);
    if (row.state==='review_required' && topups.get(row.orderId)?.status!=='paid') issue('review');
  }
  return {counts,examples,transactions:ledger.size,accounts:accounts.size};
}

const sources={
  users:['users','uid role balance systemMerchant'],
  ledger:['bank/ledger/transactions','type amount free reservationId payerUid boothUid uid originalTransactionId orderId checkoutId topUpOrderId depositEventId cashAmount'],
  refunds:['bank/ledger/cancellationRequests','status channel createdAt shopUid payerUid amount reversalTransactionId'],
  orders:['bank/checkout/orders','status transactionId payerUid shopUid amount reservationId'],
  checkouts:['bank/checkout/reservationCheckouts','status transactionId payerUid merchantUid amount paidAt callbackState'],
  topups:['bank/topup/topUpOrders','status uid requestedPoints transferAmount transactionId depositEventId'],
  deposits:['bank/topup/depositEvents','state amount orderId transactionId'],
};
// Keep the full balance and reversal checks. Between clean full scans only
// re-read checkout/deposit links for receipts created since the last full scan.
export async function scanLedger(db,since=0) {
  return db.runTransaction(async tx=>{
    const snapshot={};
    for (const [key,[path,fields]] of Object.entries(sources)) {
      if(since && !['users','ledger','refunds'].includes(key)) continue;
      const mask=fields.split(' ');
      if(since && key==='ledger') mask.push('createdAt');
      const rows=await tx.get(db.collection(path).select(...mask));
      snapshot[key]=new Map(rows.docs.map(doc=>[doc.id,doc.data()]));
    }
    const changed=new Set();
    if(since){
      const ids={orders:new Set(),checkouts:new Set(),topups:new Set(),deposits:new Set()};
      for(const [id,row] of snapshot.ledger){
        if(row.createdAt?.toMillis?.()<since)continue;
        changed.add(id);
        if(row.orderId) ids.orders.add(row.orderId);
        if(row.checkoutId) ids.checkouts.add(row.checkoutId);
        if(row.topUpOrderId) ids.topups.add(row.topUpOrderId);
        if(row.depositEventId) ids.deposits.add(row.depositEventId);
      }
      for(const [key,values] of Object.entries(ids)){
        const [path,fields]=sources[key], refs=[...values].map(id=>db.collection(path).doc(id));
        snapshot[key]=new Map();
        for(let i=0;i<refs.length;i+=100){
          const docs=await tx.getAll(...refs.slice(i,i+100),{fieldMask:fields.split(' ')});
          for(const doc of docs) if(doc.exists)snapshot[key].set(doc.id,doc.data());
        }
      }
    }
    const now=Date.now();
    const followUp=[...snapshot.refunds.values()].some(x=>x.status==='processing') ||
      [...snapshot.checkouts.values()].some(x=>x.status==='paid' && x.callbackState!=='delivered');
    return {...reconcile(snapshot,now,since?changed:null),checkedAt:now,followUp,
      mode:since?'incremental':'full',linksChecked:since?changed.size:snapshot.ledger.size};
  },{readOnly:true});
}

export async function checkOperations(){
  const db=getFirestore(),ref=getDatabase().ref('internal/reconciliation');
  const {change='initial',forceFull='initial',report:prior,alert}=(await ref.get()).val() || {};
  if (prior?.change===change && forceFull===prior.forceFull && prior.mode==='full' && !prior.followUp && Date.now()-prior.checkedAt<day && !alert?.retry && !alert?.pending) return;
  let report;
  try {
    const now=Date.now();
    const quick=prior?.fullAt && prior.forceFull===forceFull && now-prior.fullAt<30*60000 &&
      !prior.followUp && !Object.keys(prior.counts||{}).length && !alert;
    let result=await scanLedger(db,quick?prior.fullAt-60000:0);
    if(quick && (result.followUp || Object.keys(result.counts).length))result=await scanLedger(db);
    report={...result,change,forceFull,fullAt:result.mode==='full'?now:prior.fullAt};
  } catch {
    console.error('Ledger reconciliation failed');
    report={checkedAt:Date.now(),counts:{scan:1},followUp:true};
  }
  await ref.child('report').set(report);
  const kinds=Object.keys(report.counts).sort();
  if (!kinds.length) {
    if (alert) await ref.child('alert').remove();
    return;
  }
  const signature=createHash('sha256').update(JSON.stringify(kinds.map(k=>[k,report.counts[k]]))).digest('hex');
  const critical=!!(report.counts.balance || report.counts.merchant);
  if (alert && !alert.retry) {
    if (alert.signature===signature) {
      if (alert.pending) await ref.child('alert/pending').remove();
      return;
    }
    if (!critical && Date.now()-alert.sentAt<3600000) {
      await ref.child('alert/pending').set(true);
      return;
    }
  }
  const retry=alert?.retry && alert.signature===signature;
  const sentAt=retry ? alert.sentAt : Date.now();
  const attempts=retry ? alert.attempts+1 : 1;
  const ticket=critical && (retry && alert.ticket || await tryIncident('PAY-71','checkOperations',{external:true}));
  let sent;
  try {
    sent=await alertAdministrators(db,'ops-'+sentAt,retry ? alert.delivered || [] : [],false,ticket?incidentNotice('PAY-71',ticket):null);
  } catch {
    sent={failed:true,delivered:retry ? alert.delivered || [] : []};
  }
  if (sent.failed) console.error('Administrator notification delivery incomplete');
  await ref.child('alert').set({signature,sentAt,attempts,...(ticket && {ticket}),retry:sent.failed && attempts<3,delivered:sent.failed ? sent.delivered : []});
}

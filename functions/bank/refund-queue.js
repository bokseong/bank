import { createHash, randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { inOrder } from './admission.js';
import { readProfile } from './profile-path.js';
import { boothStaffScope } from './bank-roles.js';
import { checkSession } from './operator-auth.js';
import { rejectMissedRefund } from './no-show.js';
import { reconcileBoothRefund } from './booth-wait.js';

const queue = db => db.collection('bank/ledger/refundQueue');
const fingerprint = value => createHash('sha256').update(String(value)).digest('hex');
const deny = () => { throw new HttpsError('permission-denied','환불 승인 권한을 확인하세요.'); };
const invalid = message => { throw new HttpsError('failed-precondition',message); };
const transient = e => [4,8,10,13,14,'aborted','deadline-exceeded','unavailable','internal','resource-exhausted'].includes(e.code);
const inbox = (db,id) => db.doc('info/booths/items/'+id+'/staff/refunds');

export const refundQueueRef = (db,id) => queue(db).doc(id);

// Only persist the identity and facts needed for revalidation. Never store ID tokens.
async function checkActor(db,reader,item) {
  const {actorUid:uid,boothId,authTime,keyHash,role}=item;
  const council=boothId==='council';
  const [actor,booth]=await Promise.all([
    readProfile(db,uid,reader).then(s=>s.data()),
    council ? {merchantUid:'reservation-system',name:'학생회 먹거리 부스'} :
      reader.get(db.doc('info/booths/items/'+boothId)).then(s=>s.data())
  ]);
  if (!booth || actor?.status!=='active' || actor.withdrawalId || actor.systemMerchant ||
      (role && actor.role!==role)) deny();
  if (keyHash && (!actor.passkeyId || fingerprint(actor.passkeyId)!==keyHash)) deny();
  const auth={uid,token:{auth_time:authTime,...(keyHash && {
    firebase:{sign_in_provider:'custom'},passkeyLogin:actor.passkeyId,passkeyRole:actor.role
  })}};
  checkSession(actor,auth);
  const scope=boothStaffScope(actor,auth,booth,boothId);
  if (scope!=='admin' && (council ? scope!=='worker' : scope!=='manager')) deny();
  return {actor,booth,council};
}

function checkSale(sale,context,actorUid) {
  if(sale?.nonRefundable===true) invalid('기부 완료 후에는 환불하거나 취소할 수 없습니다.');
  const {booth,council}=context;
  if (sale?.type!==(council?'reservation_payment':'payment') || sale.payerUid===actorUid ||
      !sale.boothUid || !sale.payerUid ||
      ![booth.merchantUid,...(booth.legacyMerchantUids||[])].includes(sale.boothUid)) deny();
  if (!Number.isSafeInteger(sale.amount) || sale.amount<=0) invalid('환불할 수 없습니다.');
}

// Share an in-flight result only after each caller passes authorization.
// The durable job and transaction still guard concurrent workers on other instances.
const active = new Map();
// Coalesce concurrent preflight lookups, never reuse a result across turns.
// The committing transaction always re-reads every authorization document.
const bursts=new WeakMap();
function preflight(db) {
  if (!bursts.has(db)) {
    bursts.set(db,groupedReads(db));
    setImmediate(()=>bursts.delete(db));
  }
  return bursts.get(db);
}
export async function approveRefund(db,auth,boothId,saleId) {
  const ref=refundQueueRef(db,saleId);
  const item={actorUid:auth.uid,boothId,authTime:auth.token.auth_time ?? null,
    keyHash:auth.token.passkeyLogin ? fingerprint(auth.token.passkeyLogin) : null};
  const reader=preflight(db);
  const [context,original,prior]=await Promise.all([
    checkActor(db,reader,item),
    reader.get(db.doc('bank/ledger/transactions/'+saleId)),
    reader.get(db.doc('bank/ledger/cancellationRequests/'+saleId))
  ]);
  checkSession(context.actor,auth);
  const sale=original.data();
  checkSale(sale,context,auth.uid);
  if (prior.get('status')==='approved') return {status:'already_refunded'};
  if (prior.get('status')==='processing') return {status:'processing'};
  Object.assign(item,{role:context.actor.role,merchant:sale.boothUid,payer:sale.payerUid,
    amount:sale.amount,nonce:randomUUID(),createdAt:Date.now(),due:Date.now()+60000,attempt:0});
  const key = [ref.path,boothId,auth.uid].join(':');
  const pending = active.get(key);
  if (pending) {
    const result = await pending;
    return result.status === 'refunded' ? {status:'already_refunded'} : result;
  }
  const work = enqueue(db,ref,item);
  active.set(key,work);
  try { return await work; }
  finally { active.delete(key); }
}

async function enqueue(db,ref,item) {
  const {boothId}=item, saleId=ref.id;
  try {
    await ref.create(item);
  } catch(error) {
    if (error.code!==6) throw error;
    const existing=await ref.get();
    if (!existing.exists) {
      const prior=await db.doc('bank/ledger/cancellationRequests/'+saleId).get();
      if (prior.get('status')==='approved') return {status:'already_refunded'};
      if (prior.get('status')==='processing') return {status:'processing'};
      throw new HttpsError('aborted','처리 결과를 다시 확인하세요.');
    }
    if (existing.get('boothId')!==boothId) deny();
    return {status:'queued'};
  }
  return submit(db,ref,item);
}

// Group document reads by transaction round. Never cache across retries.
export function groupedReads(tx) {
  const cache=new Map();
  let pending=[];
  async function flush(){
    const entries=pending;
    pending=[];
    try {
      const chunks=[];
      for(let i=0;i<entries.length;i+=128) chunks.push(entries.slice(i,i+128));
      await Promise.all(chunks.map(async group=>{
        const docs=await tx.getAll(...group.map(e=>e.ref));
        group.forEach((e,i)=>e.resolve(docs[i]));
      }));
    } catch(error) { entries.forEach(e=>e.reject(error)); }
  }
  function get(ref){
    if (!ref.path) return tx.get(ref); // legacy query
    if (!cache.has(ref.path)) cache.set(ref.path,new Promise((resolve,reject)=>{
      if (!pending.length) queueMicrotask(flush);
      pending.push({ref,resolve,reject});
    }));
    return cache.get(ref.path);
  }
  return {get,getAll:(...refs)=>Promise.all(refs.map(get))};
}

async function plan(read,db,{ref,item}) {
  const saleId=ref.id, job=db.doc('bank/ledger/cancellationRequests/'+saleId);
  const [pending,original,decision]=await read.getAll(ref,db.doc('bank/ledger/transactions/'+saleId),job);
  const existing=decision.data();
  if (['approved','processing'].includes(existing?.status))
    return {status:existing.status==='approved'?'already_refunded':'processing',remove:pending.get('nonce')===item.nonce};
  if (pending.get('nonce')!==item.nonce || Date.now()-item.createdAt>10*60000)
    invalid('승인 대기가 만료됐습니다. 다시 확인하세요.');
  const context=await checkActor(db,read,item);
  const sale=original.data();
  checkSale(sale,context,item.actorUid);
  if (sale.nonRefundable===true) invalid('기부 완료 후에는 환불하거나 취소할 수 없습니다.');
  if (sale.boothUid!==item.merchant || sale.payerUid!==item.payer || sale.amount!==item.amount) deny();
  if (existing && existing.status!=='awaiting_consent') invalid('이미 처리된 요청입니다.');
  if (existing && (existing.payerUid!==item.payer || existing.shopUid!==item.merchant || existing.amount!==item.amount)) deny();
  if (context.council && (existing?.channel!=='reservation' || existing.reservationId!==sale.reservationId)) deny();
  const [m,p,config]=await Promise.all([readProfile(db,item.merchant,read),readProfile(db,item.payer,read),read.get(db.doc('info/site'))]);
  if (p.get('status')!=='active' || p.get('withdrawalId') || config.get('refundEnabled')===false ||
      !Number.isSafeInteger(m.get('balance')) || m.get('balance')<sale.amount) invalid('환불할 수 없습니다.');
  const updates=[];
  const hold=context.council && !await rejectMissedRefund(read,db,sale,undefined,existing);
  if (!context.council) await reconcileBoothRefund({...read,
    update:(ref,data)=>updates.push(tx=>tx.update(ref,data)),
    set:(ref,data,options)=>updates.push(tx=>tx.set(ref,data,options))},db,saleId,sale,existing);
  const refund=hold ? null : db.collection('bank/ledger/transactions').doc();
  const now=FieldValue.serverTimestamp();
  return {status:hold?'processing':'refunded',remove:true,merchant:m,amount:item.amount,refund,
    apply(tx){
      if (hold) {
        // Council stock and pickup state are finalized by the existing callback.
        tx.update(job,{status:'processing',shopConsent:true,consentedBy:item.actorUid,consentedAt:now});
        return;
      }
      for (const update of updates) update(tx);
      tx.update(p.ref,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(item.amount),lastTransactionId:refund.id});
      tx.set(job,{transactionId:saleId,kind:existing?.kind||'refund',shopUid:item.merchant,payerUid:item.payer,
        amount:item.amount,participantUids:[item.payer,item.merchant],status:'approved',reversalTransactionId:refund.id,
        shopConsent:true,consentedBy:item.actorUid,resolvedAt:now,createdAt:existing?.createdAt||now},{merge:true});
      tx.create(refund,{type:existing?.kind==='cancellation'?'cancellation':'refund',cancellationRequestId:saleId,
        buyerStudentId:sale.buyerStudentId ?? p.get('studentId') ?? '',originalTransactionId:saleId,boothUid:item.merchant,
        boothName:context.booth.name,payerUid:item.payer,amount:item.amount,participantUids:[item.payer,item.merchant],
        processedBy:item.actorUid,createdAt:now});
    }};
}

async function commitGroup(jobs) {
  const {db,item}=jobs[0];
  return db.runTransaction(async tx=>{
    const read=groupedReads(tx);
    const results=await Promise.allSettled(jobs.map(j=>plan(read,db,j)));
    const plans=results.map(r=>{if(r.status==='rejected')throw r.reason;return r.value;});
    const amount=plans.reduce((n,p)=>n+(p.amount||0),0);
    if (amount) {
      const merchant=plans.find(p=>p.merchant).merchant;
      if (!Number.isSafeInteger(amount) || amount>merchant.get('balance')) invalid('부스 환불 잔액을 확인하세요.');
      const last=plans.filter(p=>p.refund).at(-1);
      tx.update(merchant.ref,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(-amount),...(last && {lastTransactionId:last.refund.id})});
      tx.set(inbox(db,item.boothId),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
    }
    return plans.map((p,i)=>{
      p.apply?.(tx);
      if (p.remove) tx.delete(jobs[i].ref);
      return {status:p.status};
    });
  },{maxAttempts:4});
}

async function submit(db,ref,item) {
  try {
    return await inOrder(db,'payment:'+item.merchant,commitGroup,
      {db,ref,item,uid:item.payer,orderId:ref.id,groupKey:item.boothId,batchLimit:32},25000);
  } catch(error) {
    const retry=(transient(error) || !(error instanceof HttpsError)) && item.attempt<5 && Date.now()-item.createdAt<10*60000;
    await db.runTransaction(async tx=>{
      const current=await tx.get(ref);
      if (current.get('nonce')!==item.nonce || current.get('attempt')!==item.attempt) return;
      if (retry) tx.update(ref,{attempt:item.attempt+1,due:Date.now()+30000});
      else {
        tx.delete(ref);
        tx.set(inbox(db,item.boothId),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
      }
    });
    if (retry) return {status:'queued'};
    throw error;
  }
}

export async function retryRefunds(db,now=Date.now()) {
  const due=await queue(db).where('due','<=',now).orderBy('due').limit(100).get();
  const results=await Promise.allSettled(due.docs.map(d=>submit(db,d.ref,d.data())));
  return {retried:results.length,failed:results.filter(r=>r.status==='rejected').length};
}

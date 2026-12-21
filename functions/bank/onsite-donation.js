import {randomUUID} from 'node:crypto';
import {HttpsError} from 'firebase-functions/v2/https';
import {FieldValue,Timestamp} from 'firebase-admin/firestore';
import {boothStaffScope, hasBoothSession, normalizeRole, paymentRoles} from './bank-roles.js';
import {assignSettlement} from './booth-settlement.js';
import {readProfile} from './profile-path.js';
import {grantRef,requireApproval} from './payment-security.js';
import {checkSession} from './operator-auth.js';

const fail = message => new HttpsError('failed-precondition',message);
const positive = n => Number.isSafeInteger(n) && n > 0;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const validRule = r => positive(r?.unit) && positive(r?.quantity) && positive(r?.version);
const rulesRef = db => db.doc('info/donationRewards');
const periodsRef = (db,uid) => db.collection('bank/donations/accounts').doc(uid).collection('periods');
const fundRef = db => db.doc('bank/donations/finance/totals');

async function donationFund(tx,db) {
  const saved=await tx.get(fundRef(db));
  if(saved.exists) return {saved:saved.data()};
  // Include receipts collected before the dedicated fund existed, even from former booths.
  const paid=await tx.get(db.collection('bank/donations/sessions').where('status','==','paid').select('receipt'));
  const opening={gross:0,refunds:0,count:0,refundCount:0};
  for(const doc of paid.docs) {
    const r=doc.get('receipt');
    if(!positive(r?.amount)) throw fail('기존 기부 전표의 금액을 확인하세요.');
    opening.gross+=r.amount;
    opening.count++;
    if(r.refunded){opening.refunds+=r.amount;opening.refundCount++;}
  }
  return {opening};
}

export async function donationFundReport(tx,db) {
  const {saved={},opening=saved.opening}=await donationFund(tx,db);
  const gross=opening.gross+(saved.gross||0), refunds=opening.refunds+(saved.refunds||0);
  return {gross,refunds,net:gross-refunds,count:opening.count+(saved.count||0),refundCount:opening.refundCount+(saved.refundCount||0)};
}

function recordDonation(tx,db,fund,amount,refunded) {
  const changes=refunded ? {refunds:FieldValue.increment(amount),refundCount:FieldValue.increment(1)}
    : {gross:FieldValue.increment(amount),count:FieldValue.increment(1)};
  if(fund.opening) changes.opening=fund.opening;
  tx.set(fundRef(db),changes,{merge:true});
}
function sessionRef(db,token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) throw fail('기부 QR을 다시 스캔하세요.');
  return db.collection('bank/donations/sessions').doc(token);
}
function reward(carry,amount,rule) {
  const total=carry+amount;
  const tickets=Math.floor(total/rule.unit)*rule.quantity;
  if (!nonnegative(carry) || !nonnegative(total) || !nonnegative(tickets)) throw fail('응모권 집계를 확인하세요.');
  return {tickets,carry:total%rule.unit};
}

// The caller checks the active admin1 role inside the same transaction.
export async function donationSettings(tx,db,input,uid) {
  const ref=rulesRef(db), old=(await tx.get(ref)).data();
  if(input.action==='donationSettings') {
    return {rule:old || null,booths:[{id:'council-donate',name:'기부 부스'}]};
  }
  if(!positive(input.unit) || !positive(input.quantity)) throw new HttpsError('invalid-argument','단위 포인트와 지급 장수는 양의 정수로 입력하세요.');
  if(input.version!==(old?.version || 0)) throw fail('다른 관리자가 기준을 변경했습니다. 다시 열어 주세요.');
  if(input.boothId && input.boothId!=='council-donate') throw fail('전용 기부 부스에서만 기부금을 받습니다.');
  if(old?.unit===input.unit && old.quantity===input.quantity && old.boothId==='council-donate') return {rule:old};
  const rule={unit:input.unit,quantity:input.quantity,boothId:'council-donate',version:(old?.version || 0)+1};
  tx.set(ref,{...rule,updatedAt:FieldValue.serverTimestamp(),updatedBy:uid});
  return {rule};
}

function checkDonationBooth(booth, boothId, config, rule) {
  if (!validRule(rule)) throw fail('1급 관리자가 기부 응모권 지급 기준을 먼저 설정하세요.');
  if (!booth || rule.boothId!==boothId || boothId !== 'council-donate') {
    throw new HttpsError('failed-precondition','지정된 기부 부스를 선택하세요.');
  }
  if (config.festivalEnded || config.systemOpen === false || config.paymentStops?.[boothId] ||
      config.paymentsEnabled === false || booth.onsiteQrEnabled === false || booth.breakActive || booth.breakUntil > Date.now()) {
    throw new HttpsError('failed-precondition','지금은 이 부스에서 기부를 받을 수 없습니다.');
  }
}

export async function handleDonation({tx,db,ref,booth,user,auth,input}) {
  const operator = ['admin','manager'].includes(boothStaffScope(user,auth,booth,ref.id));
  const donor = paymentRoles.includes(normalizeRole(user.role)) && !hasBoothSession(user,auth);
  if (user.withdrawalId || user.systemMerchant || (input.action === 'donationInspect' ? !donor : !operator)) {
    throw new HttpsError('permission-denied','기부 접수 권한을 확인하세요.');
  }
  let session;
  if (input.action!=='donationIssue') {
    session=(await tx.get(sessionRef(db,input.token))).data();
    if (session?.boothId!==ref.id) throw fail('기부 QR을 다시 확인하세요.');
    if (input.action==='donationState') {
      if (session.issuedBy!==auth.uid) throw new HttpsError('permission-denied','본인이 발급한 QR을 확인하세요.');
      return {status:session.status};
    }
    if (session.status==='paid' && session.payerUid===auth.uid) return {receipt:session.receipt};
  }
  const site = await tx.get(db.doc('info/site'));
  const config = site.data() || {};
  const rule=(await tx.get(rulesRef(db))).data();
  checkDonationBooth(booth,ref.id,config,rule);
  const now = Date.now();
  if (input.action === 'donationIssue') {
    const previous=input.previous && await tx.get(sessionRef(db,input.previous));
    if (previous && (previous.get('issuedBy')!==auth.uid || previous.get('boothId')!==ref.id)) throw fail('이전에 발급한 QR을 확인하세요.');
    const token = randomUUID().replaceAll('-','');
    const expiresAt = now + 120000, shopUid=await assignSettlement(tx,db,ref,booth);
    if (previous && previous.get('status')==='open') tx.update(previous.ref,{status:'replaced'});
    tx.create(sessionRef(db,token),{expiresAt:Timestamp.fromMillis(expiresAt),issuedBy:auth.uid,boothId:ref.id,shopUid,status:'open'});
    return {token,expiresAt,boothName:booth.name};
  }
  if (session.shopUid!==booth.merchantUid) throw fail('기부 QR을 다시 확인하세요.');
  if (session.status!=='open' || session.expiresAt.toMillis()<=now) throw fail('이미 사용했거나 만료된 기부 QR입니다.');
  return {boothName:booth.name,expiresAt:session.expiresAt.toMillis(),min:config.minPayment || 1,max:config.maxPayment || 1000000,
    unit:rule.unit,quantity:rule.quantity,version:rule.version,carry:user.donationCarryPoints ?? 0};
}

export async function submitDonation(db,request) {
  const {auth,data}=request, uid=auth.uid;
  const qr=sessionRef(db,data.token);
  const order=db.collection('bank/checkout/orders').doc('donation-'+data.token);
  const sale=db.collection('bank/ledger/transactions').doc();
  return db.runTransaction(async tx=>{
    const session=(await tx.get(qr)).data();
    if (!session || session.boothId!==data.boothId) throw fail('기부 QR을 다시 확인하세요.');
    if (session.status==='paid' && session.payerUid===uid && session.receipt.amount===data.amount) return session.receipt;
    if(data.acceptedNoRefund!==true) throw fail('화면을 새로고침하고 기부 환불 불가 안내를 확인해 주세요.');
    if (session.status!=='open' || session.expiresAt.toMillis()<=Date.now()) throw fail('이미 사용했거나 만료된 기부 QR입니다.');
    const [site,boothSnap,ruleSnap]=await tx.getAll(db.doc('info/site'),db.collection('info/booths/items').doc(session.boothId),rulesRef(db));
    const config=site.data() || {}, booth=boothSnap.data(), rule=ruleSnap.data();
    checkDonationBooth(booth,session.boothId,config,rule);
    const {amount}=data;
    if (!positive(amount) || amount<(config.minPayment || 1) || amount>(config.maxPayment || 1000000)) throw fail('기부 가능 금액을 확인하세요.');
    if (!validRule(rule) || rule.version!==data.version) throw fail('지급 기준이 변경되었습니다. QR을 다시 확인하세요.');
    const payer=await readProfile(db,uid,tx), shop=await readProfile(db,session.shopUid,tx);
    const user=payer.data();
    if (!user || user.status!=='active' || user.withdrawalId || user.systemMerchant || !paymentRoles.includes(normalizeRole(user.role)) ||
        hasBoothSession(user,auth) || uid===session.shopUid) throw fail('일반 모드에서 기부하세요.');
    checkSession(user,auth);
    if (booth.merchantUid!==session.shopUid || !shop.get('systemMerchant') || shop.get('status')!=='active' ||
        shop.get('settlementBoothId')!==session.boothId) throw fail('기부 부스 정산 계정을 확인하세요.');
    if (!nonnegative(user.balance) || user.balance<amount) throw fail('기부할 포인트가 부족합니다.');
    const carry=user.donationCarryPoints ?? 0, count=user.appreciationCount ?? 0;
    if (carry!==data.expectedCarry) throw fail('이월 금액이 변경되었습니다. QR을 다시 확인하세요.');
    const accrued=reward(carry,amount,rule);
    if (!nonnegative(count) || !nonnegative(count+accrued.tickets) || !nonnegative((shop.get('balance') ?? 0)+amount)) throw fail('기부 합계를 확인하세요.');
    const proof=grantRef(db,data.approval);
    const fund=await donationFund(tx,db);
    requireApproval(tx,proof ? await tx.get(proof) : null,user,uid,order.path,amount);
    recordDonation(tx,db,fund,amount,false);
    const number=(fund.opening?.count ?? fund.saved.opening.count)+(fund.saved?.count || 0)+1;
    if(!positive(number)) throw fail('기부 번호를 확인하세요.');
    const donationNo='council-donate-'+String(number).padStart(4,'0');
    const now=FieldValue.serverTimestamp(), receipt={donationNo,amount,tickets:accrued.tickets,carry:accrued.carry,transactionId:sale.id};
    const periods=periodsRef(db,uid);
    tx.set(periods.doc(String(rule.version)),{version:rule.version,unit:rule.unit,quantity:rule.quantity,net:FieldValue.increment(amount)},{merge:true});
    tx.update(payer.ref,{balance:user.balance-amount,balanceVersion:FieldValue.increment(1),lastTransactionId:sale.id,updatedAt:now,
      appreciationCount:count+accrued.tickets,donationCarryPoints:accrued.carry});
    tx.update(shop.ref,{balance:FieldValue.increment(amount),balanceVersion:FieldValue.increment(1),lastTransactionId:sale.id,updatedAt:now});
    tx.create(order,{source:'onsiteDonation',donationNo,nonRefundable:true,festivalBoothId:session.boothId,shopUid:session.shopUid,shopName:booth.name,payerUid:uid,amount,
      productName:'현장 기부',status:'paid',createdAt:now,paidAt:now,transactionId:sale.id});
    tx.create(sale,{type:'payment',source:'onsiteDonation',festivalBoothId:session.boothId,donationNo,nonRefundable:true,donationRuleVersion:rule.version,donationTickets:accrued.tickets,
      amount,payerUid:uid,buyerStudentId:user.studentId || '',boothUid:session.shopUid,boothName:booth.name,memo:'현장 포인트 기부',
      orderId:order.id,participantUids:[uid,session.shopUid],createdAt:now});
    tx.update(qr,{status:'paid',payerUid:uid,receipt});
    return receipt;
  });
}

// Replay totals by historical rate so out-of-order refunds preserve cash awards
// and correctly restore points carried across rate changes.
export async function reverseDonationRewards(tx,db,sale) {
  const payer=await readProfile(db,sale.payerUid,tx);
  const periods=await tx.get(periodsRef(db,sale.payerUid).orderBy('version'));
  const original=periods.docs.find(doc=>doc.get('version')===sale.donationRuleVersion);
  if (!original || original.get('net')<sale.amount) throw fail('기부 적립 내역을 확인하세요.');
  function totals(refunded) {
    let carry=0,tickets=0;
    for(const doc of periods.docs) {
      const r=doc.data(), net=r.net-(refunded && doc.id===original.id ? sale.amount : 0);
      if (!net) continue;
      const next=reward(carry,net,r); carry=next.carry;tickets+=next.tickets;
    }
    return {carry,tickets};
  }
  const before=totals(false), after=totals(true);
  const count=payer.get('appreciationCount')+after.tickets-before.tickets;
  if(!nonnegative(count) || before.carry!==payer.get('donationCarryPoints')) throw fail('현재 기부 응모권 집계를 확인하세요.');
  const fund=await donationFund(tx,db);
  recordDonation(tx,db,fund,sale.amount,true);
  tx.update(original.ref,{net:FieldValue.increment(-sale.amount)});
  tx.update(payer.ref,{appreciationCount:count,donationCarryPoints:after.carry});
  tx.update(sessionRef(db,sale.orderId.slice('donation-'.length)),{'receipt.refunded':true});
}

import {isFreePayment} from './payment-audit.js';
import {FieldValue} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {readProfile} from './profile-path.js';

const blocked = message => { throw new HttpsError('failed-precondition', message); };

// A live ticket takes precedence while staff can undo a missed pickup. Its
// minimal settlement receipt is written atomically with archival.
export async function missedSale(tx, db, sale, knownOrder, checkingRefund = false) {
  if (sale.source==='onsiteDonation') return false;
  let boothId, rowId;
  if (sale.type === 'reservation_payment') {
    boothId = 'council';
    rowId = sale.reservationId;
  } else if (sale.type === 'payment' && sale.orderId) {
    const order = knownOrder ?? await tx.get(db.doc('bank/checkout/orders/'+sale.orderId));
    boothId = order.get('festivalBoothId');
    rowId = order.get('waitRowId') || (order.get('bookingUid') ? sale.orderId : 'payment-'+sale.orderId);
    if (boothId && !order.get('waitRowId') && !order.get('bookingUid')) {
      const pointer = await tx.get(db.doc('reservation/'+boothId+'/customerTickets/'+sale.payerUid));
      const priorId = pointer.get('rowId');
      if (priorId && priorId !== rowId) {
        const prior = await tx.get(db.doc('reservation/'+boothId+'/tickets/'+priorId));
        if (prior.get('source') === 'onsite' && prior.get('uid') === sale.payerUid &&
            prior.get('createdAt')?.toMillis() <= sale.createdAt?.toMillis()) {
          if (prior.get('status') === 'no_show') return true;
          rowId = priorId;
        }
      }
    }
  }
  if (!boothId || !rowId) return false;
  const root = db.doc('reservation/'+boothId);
  const [live, receipt] = await tx.getAll(root.collection('tickets').doc(rowId), root.collection('missedReceipts').doc(rowId));
  if (checkingRefund && sale.type === 'payment' && !receipt.exists &&
      (!live.exists || live.get('uid') !== sale.payerUid || live.get('status') === 'picked_up')) {
    blocked('수령을 완료했거나 대기표를 확인할 수 없는 결제는 환불할 수 없습니다.');
  }
  if (live.exists) {
    return (live.get('uid') || live.get('customerUid')) === sale.payerUid &&
      (live.get('currentStatus') || live.get('status')) === 'no_show';
  }
  return receipt.exists && receipt.get('uid') === sale.payerUid;
}

export function pickupRefundUntil(sale) {
  const at=sale.pickupAt?.toMillis?.();
  return sale.reservationStatus==='picked_up' && Number.isFinite(at) ? at+10*60_000 : 0;
}

// Only server-written sale and request timestamps count. An accepted request
// stays eligible while staff review it, even after the live ticket is archived.
export async function rejectMissedRefund(tx, db, sale, order, request, receivedAt=Date.now()) {
  if (sale.reservationStatus==='picked_up') {
    const deadline=pickupRefundUntil(sale);
    const time=request?.status==='awaiting_consent' ? request.createdAt?.toMillis?.() : receivedAt;
    if (!deadline || !Number.isFinite(time) || time>=deadline)
      blocked('수령 완료 후 10분 이내에만 환불을 요청할 수 있습니다.');
    return true;
  }
  if (sale.reservationStatus==='no_show' || await missedSale(tx, db, sale, order, true)) blocked('미수령 결제는 회원 탈퇴를 확정할 때만 환불됩니다.');
  return false;
}

// Read the complete settlement plan before writing anything. If the user
// declines forfeiture, neither the shop balances nor the refund ledger change.
export async function planMissedRefunds(tx, db, uid) {
  const ledger = db.collection('bank/ledger/transactions');
  const history = await tx.get(ledger.where('payerUid','==',uid));
  const refunds = [], merchants = new Map();
  let total = 0;
  for (const sale of history.docs) {
    if (isFreePayment(sale.data()) || !await missedSale(tx, db, sale.data())) continue;
    const job = db.collection('bank/ledger/cancellationRequests').doc(sale.id);
    const previous = await tx.get(job);
    if (previous.get('status') === 'approved') continue;
    if (previous.get('status') === 'processing') blocked('진행 중인 환불이 끝난 뒤 다시 시도하세요.');
    const amount = sale.get('amount'), shop = sale.get('boothUid');
    if (!Number.isSafeInteger(amount) || amount <= 0 || !shop) blocked('미수령 원결제를 확인하세요.');
    let merchant = merchants.get(shop);
    if (!merchant) {
      merchant = {profile:await readProfile(db, shop, tx), amount:0};
      merchants.set(shop, merchant);
    }
    merchant.amount += amount;
    if (!Number.isSafeInteger(merchant.profile.get('balance')) || merchant.profile.get('balance') < merchant.amount) blocked('부스 환불 잔액을 확인하세요.');
    refunds.push({sale, job, refund:ledger.doc(), merchant, amount, shop});
    total += amount;
  }
  return {total, jobs:new Set(refunds.map(row=>row.job.id)), apply(studentId) {
    for (const {sale, job, refund, merchant, amount, shop} of refunds) {
      const parties = {payerUid:uid, boothUid:shop, participantUids:[uid,shop]};
      const stamp = FieldValue.serverTimestamp();
      tx.update(merchant.profile.ref,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(-amount),lastTransactionId:refund.id});
      tx.create(refund,{...parties,type:'refund',amount,originalTransactionId:sale.id,cancellationRequestId:sale.id,
        boothName:sale.get('boothName') || '',buyerStudentId:studentId,processedBy:uid,memo:'회원 탈퇴 미수령 환불',createdAt:stamp});
      tx.set(job,{...parties,transactionId:sale.id,kind:'refund',status:'approved',amount,shopUid:shop,
        reversalTransactionId:refund.id,consentedBy:uid,createdAt:stamp,
        declineReason:FieldValue.delete(),declinedAt:FieldValue.delete(),declinedBy:FieldValue.delete(),
        pickupRowId:FieldValue.delete()},{merge:true});
    }
  }};
}

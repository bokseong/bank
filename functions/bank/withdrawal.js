import {FieldValue} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {readProfile} from './profile-path.js';

const openStates = ['payment_pending','waiting','called','held','preparing','ready'];
const fail = message => { throw new HttpsError('failed-precondition',message,{withdrawalReason:'reservation_conflict'}); };

async function cancelTicket(db, ticketRef, uid, attempt, paidOrders) {
  const council = ticketRef.parent.parent.id === 'council';
  const ledger = db.collection('bank/ledger/transactions');
  await db.runTransaction(async tx=>{
    const [ticket,user] = await Promise.all([tx.get(ticketRef),readProfile(db,uid,tx)]);
    if (user.get('withdrawalId') !== attempt.id) fail('탈퇴 상태를 다시 확인하세요.');
    if (!ticket.exists || !openStates.includes(ticket.get(council?'currentStatus':'status'))) return;
    const owns = council ? (ticket.get('customerUid') ? ticket.get('customerUid')===uid :
      attempt.studentId && ticket.get('studentIdNormalized')===attempt.studentId && ticket.get('studentName')===attempt.name) : ticket.get('uid')===uid;
    if (!owns) return;
    const sales = new Set();
    let checkout;
    if (council) {
      checkout = await tx.get(db.collection('bank/checkout/reservationCheckouts').doc(ticket.id));
      const saleId=ticket.get('paymentTransactionId') || checkout.get('transactionId');
      if (saleId) sales.add(saleId);
      else if (ticket.get('paymentStatus')==='paid' || checkout.get('status')==='paid') fail('학생회 예약의 원결제 확인이 필요합니다.');
    } else {
      const boothId=ticketRef.parent.parent.id;
      const pointer=await tx.get(ticketRef.parent.parent.collection('customerTickets').doc(uid));
      for (const order of paidOrders) {
        if (order.get('source')==='onsiteDonation' || order.get('festivalBoothId')!==boothId || order.get('status')!=='paid' || !order.get('amount')) continue;
        const linked=order.get('waitRowId');
        const legacy=!linked && pointer.get('rowId')===ticket.id && ticket.get('source')==='onsite' &&
          order.get('paidAt')?.toMillis() >= ticket.get('createdAt')?.toMillis() && !order.get('bookingUid');
        if ((linked===ticket.id || (!linked && (order.id===ticket.id || 'payment-'+order.id===ticket.id)) || legacy) && order.get('transactionId')) sales.add(order.get('transactionId'));
      }
      if (ticket.get('source')==='boothReservation' && ticket.get('free')===false && !sales.size) fail('부스 예약의 원결제 확인이 필요합니다.');
    }
    const refunds=[];
    const totals=new Map();
    for (const id of sales) {
      const job=db.collection('bank/ledger/cancellationRequests').doc(id);
      const [sale,previous]=await tx.getAll(ledger.doc(id),job);
      if (previous.get('status')==='approved') continue;
      if (previous.get('status')==='processing') fail('진행 중인 환불이 끝난 뒤 다시 시도하세요.');
      const amount=sale.get('amount');
      if (!['payment','reservation_payment'].includes(sale.get('type')) || sale.get('payerUid')!==uid ||
          !Number.isSafeInteger(amount) || amount<=0) fail('예약의 원결제 확인이 필요합니다.');
      const merchant=await readProfile(db,sale.get('boothUid'),tx);
      const total=(totals.get(merchant.ref.path) || 0)+amount;
      if (!merchant.exists || !Number.isSafeInteger(merchant.get('balance')) || merchant.get('balance')<total) fail('부스 정산 잔액을 확인한 뒤 환불할 수 있습니다.');
      totals.set(merchant.ref.path,total);
      refunds.push({sale,job,merchant,amount,id});
    }
    for (const {sale,job,merchant,amount,id} of refunds) {
      const refund=ledger.doc();
      tx.update(merchant.ref,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(-amount),lastTransactionId:refund.id});
      tx.update(user.ref,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(amount),lastTransactionId:refund.id});
      const parties={payerUid:uid,boothUid:sale.get('boothUid'),participantUids:[uid,sale.get('boothUid')]};
      tx.create(refund,{...parties,type:'refund',amount,originalTransactionId:id,cancellationRequestId:id,
        boothName:sale.get('boothName') || '',buyerStudentId:attempt.studentId || '',processedBy:uid,
        memo:'회원 탈퇴 예약 취소',createdAt:FieldValue.serverTimestamp()});
      tx.set(job,{transactionId:id,kind:'refund',status:'approved',shopUid:parties.boothUid,payerUid:uid,amount,
        participantUids:parties.participantUids,reversalTransactionId:refund.id,consentedBy:uid,createdAt:FieldValue.serverTimestamp()},{merge:true});
    }
    if (checkout?.exists) {
      if (checkout.get('status')==='pending') tx.update(checkout.ref,{status:'cancelled'});
      if (checkout.get('status')==='paid') tx.update(checkout.ref,{callbackState:'delivered',callbackLeaseId:FieldValue.delete()});
    }
    const state = council ? {currentStatus:'cancelled',teamsAhead:null,undoState:FieldValue.delete(),lastEventId:null,
      ...(sales.size ? {paymentStatus:'refund_authorized',bankRefundId:[...sales][0]} : {})} :
      {status:'cancelled',undo:FieldValue.delete()};
    tx.update(ticketRef,{...state,cancelMemo:'회원 탈퇴',handledBy:uid,updatedAt:FieldValue.serverTimestamp()});
  });
}

export async function cancelWithdrawalReservations(db,uid,attempt) {
  const council=db.collection('reservation/council/tickets'), orders=db.collection('bank/checkout/orders');
  const [owned,legacy,classes,paid,pending]=await Promise.all([
    council.where('customerUid','==',uid).get(), attempt.studentId ? council.where('studentIdNormalized','==',attempt.studentId).get() : null,
    db.collectionGroup('tickets').where('uid','==',uid).get(), orders.where('payerUid','==',uid).get(),
    orders.where('bookingUid','==',uid).where('status','==','pending').get()
  ]);
  const refs=new Map();
  for (const row of [...owned.docs,...(legacy?.docs || []),...classes.docs]) {
    if (openStates.includes(row.get('currentStatus') || row.get('status'))) refs.set(row.ref.path,row.ref);
  }
  for (const ref of refs.values()) await cancelTicket(db,ref,uid,attempt,paid.docs);
  for (const order of pending.docs) await db.runTransaction(async tx=>{
    if ((await tx.get(order.ref)).get('status')==='pending') tx.update(order.ref,{status:'cancelled'});
  });
  if (owned.size || legacy?.size) {
    await db.runTransaction(async tx=>{
      const rows=await tx.get(council.where('currentStatus','in',['waiting','called','preparing','ready']).orderBy('queueOrder'));
      rows.docs.forEach((row,i)=>{if (row.get('teamsAhead')!==i) tx.update(row.ref,{teamsAhead:i});});
    });
  }
}

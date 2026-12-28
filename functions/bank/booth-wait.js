import {rejectMissedRefund} from './no-show.js';
import {reverseDonationRewards} from './onsite-donation.js';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

export const classStates = ['waiting', 'preparing', 'ready'];
export const councilStates = [...classStates, 'called', 'held'];

function updateTicketItems(current = [], lines = [], direction = 1) {
  if (!lines.length) return {};
  const items = current.map(item => ({...item}));
  for (const {productId,name,price,quantity} of lines) {
    const existing = items.find(item => item.productId === productId && item.name === name && item.price === price);
    if (existing) existing.quantity += direction * quantity;
    else if (direction > 0) items.push({...(productId && {productId}),name,price,quantity});
  }
  const remaining = items.filter(item => item.quantity > 0);
  return {items:remaining, menu:remaining.map(item => item.name+' ×'+item.quantity).join(', ')};
}

export function reservationCode(boothId, number) {
  if (!/^[\w-]{1,128}$/.test(boothId) || !Number.isSafeInteger(number) || number < 1)
    throw new HttpsError('failed-precondition','예약 번호 설정을 확인하세요.');
  return boothId+'-'+String(number).padStart(4,'0');
}

// The order document guards retries. A second payment can join the same active onsite ticket.
export function joinBooth(tx, ref, booth, uid, name, items, context) {
  const rows = ref.firestore.doc('reservation/'+ref.id).collection('tickets');
  const ticket = ref.firestore.doc('reservation/'+ref.id).collection('customerTickets').doc(uid);
  const current = context.lookup(ticket);
  if (current.exists) {
    const active = rows.doc(current.get('rowId'));
    const entry = context.existing(active);
    if (entry.exists && classStates.includes(entry.get('status'))) {
      if (entry.get('uid') !== uid) throw new HttpsError('failed-precondition','대기표 정보를 확인하세요.');
      if (entry.get('source') === 'onsite') {
        const update = updateTicketItems(entry.get('items'),items);
        if (entry.get('paymentCount') != null) update.paymentCount = FieldValue.increment(1);
        if (Object.keys(update).length) tx.update(entry.ref,update);
      }
      return {rowId:entry.id,number:entry.get('number'),status:entry.get('status')};
    }
  }
  const number = (booth.lastNumber || 0) + 1;
  const rowId=reservationCode(ref.id,number);
  tx.create(rows.doc(rowId), {uid,name,boothName:booth.name,number,reservationNo:rowId,reservationId:rowId,
    status:'preparing',source:'onsite',...updateTicketItems([],items),paymentCount:1,createdAt:FieldValue.serverTimestamp()});
  tx.set(ticket, {rowId});
  booth.lastNumber=number;
  return {rowId,number,status:'preparing'};
}

// Only expose display fields on authorized queue and personal reservation responses.
export function ticketDetails(row) {
  const items = Array.isArray(row.items) ? row.items : [];
  const total = items.length && items.every(i => Number.isSafeInteger(i.price) && Number.isSafeInteger(i.quantity))
    ? items.reduce((sum,i) => sum + i.price * i.quantity, 0) : null;
  const totalPrice = row.menuPrice ?? total;
  const paid = row.source === 'onsite' || row.source === 'boothReservation';
  return {
    menu: items.length ? items.map(i => i.name + ' ×' + i.quantity).join(', ') : row.menu || row.menuName || row.productName || '',
    orderedAt: row.createdAt?.toMillis?.() ?? null,
    paymentStatus: row.paymentStatus || (row.free === true || (paid && totalPrice === 0) ? 'free' : paid ? 'paid' : null),
    totalPrice
  };
}

// One confirmed reservation is one team, even when the same person orders twice.
export function createBookingTicket(tx, ref, booth, uid, name, items) {
  const number = (booth.lastNumber || 0) + 1;
  const rowId=reservationCode(ref.id,number);
  const row = ref.firestore.doc('reservation/'+ref.id).collection('tickets').doc(rowId);
  const menu = items.map(item => item.name+' ×'+item.quantity).join(', ');
  tx.create(row,{uid,name,boothName:booth.name,number,reservationId:rowId,reservationNo:rowId,status:'waiting',source:'boothReservation',free:items.every(item=>item.price === 0),items,menu,createdAt:FieldValue.serverTimestamp()});
  booth.lastNumber=number;
  return {rowId,number,status:'waiting'};
}

// Older orders did not record their ticket. Only an active onsite ticket from
// the same booth and payment interval can have been created by such an order.
export async function reconcileBoothRefund(tx, db, saleId, sale, request) {
  if (request?.status==='awaiting_consent' && (request.transactionId!==saleId ||
      request.payerUid!==sale.payerUid || request.shopUid!==sale.boothUid || request.amount!==sale.amount))
    throw new HttpsError('failed-precondition','환불 요청과 원결제가 일치하지 않습니다.');
  if (sale.source==='onsiteDonation') return reverseDonationRewards(tx,db,sale);
  const orderSnap = sale.orderId ? await tx.get(db.collection('bank/checkout/orders').doc(sale.orderId)) : null;
  // A delivered order must not change a subsequent queue entry or undo delivery.
  if (await rejectMissedRefund(tx, db, sale, orderSnap, request) || !orderSnap) return;
  const order = orderSnap.data();
  if (!order?.festivalBoothId) return;
  const booth = db.collection('info/booths/items').doc(order.festivalBoothId);
  const ticket = db.doc('reservation/'+booth.id).collection('customerTickets').doc(sale.payerUid);
  const rowId = order.waitRowId || (await tx.get(ticket)).get('rowId');
  if (!rowId) return;
  const ref = db.doc('reservation/'+booth.id).collection('tickets').doc(rowId);
  const row = (await tx.get(ref)).data();
  if (order.source === 'boothReservation') {
    if (row?.uid !== sale.payerUid || row.source !== 'boothReservation' || !['waiting','called','held'].includes(row.status)) {
      throw new HttpsError('failed-precondition','대기 또는 보류 중인 예약만 환불할 수 있습니다.');
    }
    tx.update(ref,{status:'cancelled'});
    return;
  }
  if (!row || row.uid !== sale.payerUid || ![...classStates,'held','no_show'].includes(row.status) ||
      row.source !== 'onsite' || row.hasReservation) return;
  if (!order.waitRowId && (!sale.createdAt || !row.createdAt || sale.createdAt.valueOf() < row.createdAt.valueOf())) return;

  let remaining;
  if (Number.isSafeInteger(row.paymentCount)) {
    remaining = Math.max(0, row.paymentCount - 1);
  } else {
    // Reconstruct the count once for an active ticket created before linkage.
    const history = await tx.get(db.collection('bank/ledger/transactions').where('payerUid','==',sale.payerUid));
    remaining = row.freeOrderCount || 0;
    for (const doc of history.docs) {
      const other = doc.data();
      if (doc.id === saleId || other.source==='onsiteDonation' || other.type !== 'payment' || other.boothUid !== sale.boothUid ||
          !other.orderId || !other.createdAt || other.createdAt.valueOf() < row.createdAt.valueOf()) continue;
      const [otherOrder, reversal] = await tx.getAll(db.collection('bank/checkout/orders').doc(other.orderId),
        db.collection('bank/ledger/cancellationRequests').doc(doc.id));
      if (otherOrder.get('festivalBoothId') === booth.id && reversal.get('status') !== 'approved') remaining++;
    }
  }
  tx.update(ref, {...(row.items ? updateTicketItems(row.items,order.items,-1) : {}), paymentCount:remaining, ...(!remaining && {status:'cancelled'})});
}

export async function activeLine(db, boothId) {
  const council = boothId === 'council';
  const collection = council ? db.collection('reservation/council/tickets') : db.doc('reservation/' + boothId).collection('tickets');
  const snap = await collection.where(council ? 'currentStatus' : 'status', 'in', council ? councilStates.filter(state=>state!=='held') : classStates).get();
  return snap.docs.map(doc => {
    const r = doc.data();
    return {id:doc.id, boothId, observed:snap.readTime.toMillis(), uid:council ? r.customerUid : r.uid, booth:council ? '학생회 먹거리 부스' : r.boothName,
      number:council ? r.reservationNo : r.number, order:council ? r.queueOrder : r.number,
      status:council ? r.currentStatus : r.status};
  }).sort((a,b)=>a.order-b.order || a.id.localeCompare(b.id)).map((row,ahead)=>({...row,ahead}));
}

export async function ownWaits(db, councilDb, uid, includeCompleted = false) {
  const [classes, council] = await Promise.all([
    db.collectionGroup('tickets').where('uid','==',uid).get(),
    councilDb.collection('reservation/council/tickets').where('customerUid','==',uid).get()
  ]);
  const rows = await Promise.all([...classes.docs,...council.docs].map(async doc=>{
    const r=doc.data(), isCouncil=doc.ref.parent.parent.id==='council';
    const states=isCouncil ? councilStates : classStates;
    const details = includeCompleted ? {...ticketDetails(r), name:isCouncil ? r.studentName : r.name} : {};
    const status=isCouncil ? r.currentStatus : r.status;
    if (includeCompleted && !isCouncil && status === 'picked_up') {
      return {...details, id:doc.id, uid, boothId:doc.ref.parent.parent.id, booth:r.boothName, number:r.number, reservationNo:r.reservationNo || null, status};
    }
    if (!states.includes(status) && status !== 'held') return null;
    const booth=isCouncil ? null : db.doc('info/booths/items/'+doc.ref.parent.parent.id);
    const [count,place]=await Promise.all([
      // 학생회 먹거리 부스의 보류(held) 팀은 줄에서 빠져 있으므로 앞 팀 수에 넣지 않는다.
      doc.ref.parent.where(isCouncil?'currentStatus':'status','in',isCouncil ? states.filter(state=>state!=='held') : states)
        .where(isCouncil?'queueOrder':'number','<',isCouncil?r.queueOrder:r.number).count().get(),
      booth?.get()
    ]);
    return {...details, id:doc.id, uid, boothId:booth?.id || 'council', booth:place?.get('name') || r.boothName || '학생회 먹거리 부스',
      reservationNo:r.reservationNo || null, number:isCouncil?r.reservationNo:r.number, ...(!includeCompleted && (r.menuName || r.menu) ? {menu:r.menuName || r.menu} : {}), ahead:count.data().count, status, free:r.free === true,
      observed:count.readTime.toMillis(), location:place?.get('floor') ? place.get('floor')+'층' : ''};
  }));
  return rows.filter(Boolean).sort((a,b)=>(a.ahead ?? Infinity)-(b.ahead ?? Infinity) || a.booth.localeCompare(b.booth));
}

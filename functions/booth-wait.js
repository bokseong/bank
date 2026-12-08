import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

export const classStates = ['waiting', 'preparing', 'ready'];
export const councilStates = [...classStates, 'called', 'held'];

// Both QR settlement and online booking use this transaction and the same counter.
export async function joinBooth(tx, ref, booth, uid, name, rowId, source) {
  const rows = ref.collection('classReservations');
  const row = rows.doc(rowId), ticket = ref.collection('customerTickets').doc(uid);
  const [prior, current] = await tx.getAll(row, ticket);
  if (prior.exists) {
    if (prior.get('uid') !== uid) throw new HttpsError('already-exists', '이미 사용된 접수 번호입니다.');
    return {number: prior.get('number'), status: prior.get('status')};
  }
  if (current.exists) {
    const entry = await tx.get(rows.doc(current.get('rowId')));
    if (entry.exists && classStates.includes(entry.get('status'))) {
      return {number: entry.get('number'), status: entry.get('status')};
    }
  }
  const number = (booth.lastNumber || 0) + 1;
  tx.create(row, {uid, name, boothName:booth.name, number, status:'preparing', source, createdAt:FieldValue.serverTimestamp()});
  tx.set(ticket, {rowId});
  tx.update(ref, {lastNumber:number});
  return {number, status:'preparing'};
}

export async function activeLine(db, boothId) {
  const council = boothId === 'council';
  const collection = council ? db.collection('reservations') : db.doc('festivalBooths/' + boothId).collection('classReservations');
  const [snap, booth] = await Promise.all([
    collection.where(council ? 'currentStatus' : 'status', 'in', council ? councilStates : classStates).get(),
    council ? null : collection.parent.get()
  ]);
  const batchSize = council ? null : booth.get('batchSize') ?? 1;
  return snap.docs.map(doc => {
    const r = doc.data();
    return {id:doc.id, boothId, batchSize, observed:snap.readTime.toMillis(), uid:council ? r.customerUid : r.uid, booth:council ? '학생회 부스' : r.boothName,
      number:council ? r.reservationNo : r.number, order:council ? r.queueOrder : r.number,
      status:council ? r.currentStatus : r.status};
  }).sort((a,b)=>a.order-b.order || a.id.localeCompare(b.id)).map((row,ahead)=>({...row,ahead}));
}

export async function ownWaits(db, councilDb, uid, includeCompleted = false) {
  const [classes, council] = await Promise.all([
    db.collectionGroup('classReservations').where('uid','==',uid).get(),
    councilDb.collection('reservations').where('customerUid','==',uid).get()
  ]);
  const rows = await Promise.all([...classes.docs,...council.docs].map(async doc=>{
    const r=doc.data(), isCouncil=doc.ref.parent.id==='reservations';
    const states=isCouncil ? councilStates : classStates;
    const status=isCouncil ? r.currentStatus : r.status;
    if (includeCompleted && !isCouncil && status === 'picked_up') {
      return {id:doc.id, uid, boothId:doc.ref.parent.parent.id, booth:r.boothName, number:r.number, status};
    }
    if (!states.includes(status)) return null;
    const booth=isCouncil ? null : doc.ref.parent.parent;
    const [count,place]=await Promise.all([
      doc.ref.parent.where(isCouncil?'currentStatus':'status','in',states)
        .where(isCouncil?'queueOrder':'number','<',isCouncil?r.queueOrder:r.number).count().get(),
      booth?.get()
    ]);
    return {id:doc.id, uid, boothId:booth?.id || 'council', booth:place?.get('name') || r.boothName || '학생회 부스',
      number:isCouncil?r.reservationNo:r.number, ...(isCouncil && r.menuName ? {menu:r.menuName} : {}), ahead:count.data().count, status:!isCouncil && status === 'waiting' ? 'preparing' : status,
      batchSize:isCouncil ? null : place?.get('batchSize') ?? 1,
      observed:count.readTime.toMillis(), location:place?.get('floor') ? place.get('floor')+'층' : ''};
  }));
  return rows.filter(Boolean).sort((a,b)=>(a.ahead ?? Infinity)-(b.ahead ?? Infinity) || a.booth.localeCompare(b.booth));
}

import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { normalizeRole, paymentRoles, hasBoothSession, boothStaffScope, passedBoothChallenge } from './bank-roles.js';

const options = { region: 'asia-northeast3', enforceAppCheck: true };
const deny = () => { throw new HttpsError('permission-denied', '이 작업을 할 권한이 없습니다.'); };
function id(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new HttpsError('invalid-argument', '대상을 선택하세요.');
  return value;
}
export const festivalDesk = onCall(options, async request => {
  const auth = request.auth;
  if (!auth) deny();
  const db = getFirestore(), input = request.data || {}, action = input.action;
  const who = db.collection('users').doc(auth.uid);
  return db.runTransaction(async tx => {
    const user = (await tx.get(who)).data();
    if (user?.status !== 'active') deny();
    const role = normalizeRole(user.role);
    const session = hasBoothSession(user, auth);
    if (action === 'leave') {
      if (user.boothSession && !session) deny();
      tx.update(who, { boothSession: FieldValue.delete(), boothChallenge: FieldValue.delete() });
      return {};
    }
    if (action === 'own') {
      if (session || !paymentRoles.includes(role)) deny();
      const [classes, council] = await Promise.all([
        tx.get(db.collectionGroup('classReservations').where('uid','==',auth.uid)),
        getFirestore('reservation').collection('reservations').where('customerUid','==',auth.uid).get()
      ]);
      return {rows:[
        ...classes.docs.map(d=>({booth:d.data().boothName,number:d.data().number,status:d.data().status})),
        ...council.docs.map(d=>({booth:'학생회 부스',number:d.data().reservationNo,status:d.data().currentStatus}))
      ]};
    }
    if (action === 'assign') {
      if (role !== 'admin1') deny();
      const uid = id(input.uid), target = db.collection('users').doc(uid);
      const assignee = (await tx.get(target)).data();
      if (assignee?.role !== 'field_admin' || assignee.status !== 'active') deny();
      const boothId = input.boothId ? id(input.boothId) : '';
      if (boothId && boothId !== 'council' && !(await tx.get(db.collection('festivalBooths').doc(boothId))).exists) deny();
      tx.update(target, { workBooth: boothId || FieldValue.delete() });
      return {};
    }
    if (action === 'choices') {
      if (!['admin1','class_rep'].includes(role)) deny();
      const booths = db.collection('festivalBooths');
      const result = await tx.get(role === 'admin1' ? booths : booths.where('managerUids','array-contains',auth.uid));
      return { booths: result.docs.map(d => ({ id:d.id, name:d.data().name })) };
    }
    const boothId = id(input.boothId);
    if (boothId === 'council') {
      if (action !== 'queue' || !boothStaffScope(user, auth, null, boothId)) deny();
      const rows = await getFirestore('reservation').collection('reservations').where('currentStatus','in',['waiting','called','held','preparing','ready']).get();
      return { rows: rows.docs.map(d => ({id:d.id, number:d.data().queueOrder, name:d.data().studentName, status:d.data().currentStatus, menu:d.data().menuName})).sort((a,b)=>a.number-b.number) };
    }
    const ref = db.collection('festivalBooths').doc(boothId), booth = (await tx.get(ref)).data();
    if (!booth) throw new HttpsError('not-found','부스가 없습니다.');
    if (action === 'challenge' || action === 'enter') {
      if (role !== 'class_rep' || !booth.managerUids?.includes(auth.uid)) deny();
      if (action === 'challenge') {
        tx.update(who, { boothChallenge:{ boothId, previous:auth.token.auth_time, since:Date.now() } });
      } else {
        const c = user.boothChallenge, t = auth.token.auth_time;
        if (!passedBoothChallenge(c, boothId, t, Date.now())) throw new HttpsError('failed-precondition','다시 본인 인증을 진행하세요.');
        tx.update(who, {boothSession:{ boothId, authTime:t }, boothChallenge:FieldValue.delete()});
      }
      return {};
    }
    const reservations = ref.collection('classReservations');
    if (action === 'reserve') {
      if (session || !paymentRoles.includes(role) || !booth.visible) deny();
      if (booth.breakActive || booth.breakUntil > Date.now()) throw new HttpsError('failed-precondition','휴식 중인 부스입니다.');
      const row = reservations.doc(id(input.operationId));
      const ticket = ref.collection('customerTickets').doc(auth.uid);
      const [prior, current] = await tx.getAll(row,ticket);
      if (prior.exists) {
        if (prior.data().uid !== auth.uid) deny();
        return {number:prior.data().number,status:prior.data().status};
      }
      if (current.exists) {
        const old = (await tx.get(reservations.doc(current.data().rowId))).data();
        if (old && old.status !== 'picked_up') return {number:old.number,status:old.status};
      }
      const number = (booth.lastNumber || 0) + 1;
      tx.set(row,{uid:auth.uid, name:user.name, boothName:booth.name, number, status:'waiting', createdAt:FieldValue.serverTimestamp()});
      tx.set(ticket,{rowId:row.id});
      tx.update(ref,{lastNumber:number});
      return {number,status:'waiting'};
    }
    const scope = boothStaffScope(user, auth, booth, boothId);
    if (!scope) deny();
    if (action === 'queue') {
      const rows = await tx.get(reservations.orderBy('number'));
      return {rows:rows.docs.map(d=>({id:d.id, name:d.data().name, number:d.data().number, status:d.data().status}))};
    }
    if (action === 'advance') {
      if (scope === 'manager') deny();
      const row = reservations.doc(id(input.rowId));
      const old = (await tx.get(row)).data();
      const next = {waiting:'preparing', preparing:'ready', ready:'picked_up'}[old?.status];
      if (!next || next !== input.next) throw new HttpsError('failed-precondition','예약 상태를 새로고침하세요.');
      tx.update(row,{status:next}); return {};
    }
    if (scope === 'worker') deny();
    if (action === 'products') return { products:booth.products || [] };
    if (action === 'stock') {
      const index = input.index;
      if (!Number.isInteger(index) || !booth.products?.[index] || booth.products[index].name !== input.name) throw new HttpsError('failed-precondition','상품을 다시 선택하세요.');
      const products = booth.products.map((p,i)=>i===index ? {...p,soldOut:input.soldOut===true}:p);
      tx.update(ref,{products});return {};
    }
    if (action === 'rest') {
      if (!Number.isInteger(input.minutes) || input.minutes < 0 || input.minutes > 1440) throw new HttpsError('invalid-argument','0~1440분을 입력하세요.');
      tx.update(ref,{breakActive:false,breakUntil:Date.now()+input.minutes*60000});return {};
    }
    if (action === 'order') {
      const item = booth.products?.[input.index];
      if (!item || item.name !== input.name || !Number.isSafeInteger(item.price) || item.price < 1 || item.soldOut || booth.breakActive || booth.breakUntil>Date.now()) throw new HttpsError('failed-precondition','현재 판매할 수 없는 상품입니다.');
      const merchant = booth.merchantUid ? db.collection('users').doc(booth.merchantUid) : db.collection('users').doc();
      if (!booth.merchantUid) {
        tx.create(merchant,{name:booth.name,role:'shop',status:'active',balance:0,systemMerchant:true});
        tx.update(ref,{merchantUid:merchant.id});
      }
      const order = db.collection('orders').doc();
      tx.create(order,{shopUid:merchant.id,shopName:booth.name,festivalBoothId:boothId,productName:item.name,quantity:1,amount:item.price,status:'pending',createdAt:FieldValue.serverTimestamp(),expiresAt:Timestamp.fromMillis(Date.now()+180000)});
      return {orderId:order.id,shopId:merchant.id};
    }
    if (action === 'sales') {
      if (!booth.merchantUid) return {balance:0,rows:[]};
      const merchant = await tx.get(db.collection('users').doc(booth.merchantUid));
      const sales = await tx.get(db.collection('transactions').where('boothUid','==',booth.merchantUid));
      return {balance:merchant.data()?.balance || 0,rows:sales.docs.map(d=>({id:d.id,amount:d.data().amount,type:d.data().type,memo:d.data().memo}))};
    }
    if (action === 'refund') {
      const saleRef = db.collection('transactions').doc(id(input.saleId)), sale = (await tx.get(saleRef)).data();
      if (!booth.merchantUid || sale?.boothUid !== booth.merchantUid || sale.type !== 'payment') deny();
      const job = db.collection('cancellationRequests').doc(saleRef.id), existing = (await tx.get(job)).data();
      if (existing?.status === 'approved') return {};
      const merchant = db.collection('users').doc(booth.merchantUid), payer = db.collection('users').doc(sale.payerUid);
      const [m,p,config] = await tx.getAll(merchant,payer,db.doc('settings/config'));
      if (!p.exists || config.data()?.refundEnabled === false || !Number.isSafeInteger(sale.amount) || sale.amount<=0 || m.data()?.balance<sale.amount) throw new HttpsError('failed-precondition','환불할 수 없습니다.');
      const refund = db.collection('transactions').doc();
      tx.update(merchant,{balance:FieldValue.increment(-sale.amount),lastTransactionId:refund.id});
      tx.update(payer,{balance:FieldValue.increment(sale.amount),lastTransactionId:refund.id});
      tx.set(job,{transactionId:saleRef.id,kind:'refund',shopUid:merchant.id,payerUid:payer.id,amount:sale.amount,participantUids:[merchant.id,payer.id],status:'approved',reversalTransactionId:refund.id,consentedBy:auth.uid,createdAt:FieldValue.serverTimestamp()},{merge:true});
      tx.create(refund,{type:'refund',originalTransactionId:saleRef.id,boothUid:merchant.id,boothName:booth.name,payerUid:payer.id,amount:sale.amount,participantUids:[merchant.id,payer.id],processedBy:auth.uid,createdAt:FieldValue.serverTimestamp()});
      return {};
    }
    throw new HttpsError('invalid-argument','알 수 없는 작업입니다.');
  });
});

import { profileRef } from './profile-path.js';
import { classStates, joinBooth, ownWaits, reconcileBoothRefund } from './booth-wait.js';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { normalizeRole, paymentRoles, hasBoothSession, boothStaffScope, passedBoothChallenge } from './bank-roles.js';

const options = { region: 'asia-northeast3', enforceAppCheck: true };
const processingWindow = 10;
const nextStatus = {waiting:'ready', preparing:'ready', ready:'picked_up'};
const deny = () => { throw new HttpsError('permission-denied', '이 작업을 할 권한이 없습니다.'); };
function id(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new HttpsError('invalid-argument', '대상을 선택하세요.');
  return value;
}
export const festivalDesk = onCall(options, async request => {
  const auth = request.auth;
  if (!auth) deny();
  const db = getFirestore(), input = request.data || {}, action = input.action;

  return db.runTransaction(async tx => {
    const who = await profileRef(db, auth.uid, tx);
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
      const rows = await ownWaits(db, getFirestore(), auth.uid, true);
      return {rows};
    }
    if (action === 'choices') {
      if (!['admin1','booth_rep'].includes(role)) deny();
      const booths = db.collection('info/booths/items');
      const result = await tx.get(role === 'admin1' ? booths : booths.where('managerUids','array-contains',auth.uid));
      return { booths: result.docs.map(d => ({ id:d.id, name:d.data().name })) };
    }
    const boothId = id(input.boothId);
    if (boothId === 'council') {
      if (action !== 'queue' || !boothStaffScope(user, auth, null, boothId)) deny();
      const rows = await getFirestore().collection('reservation/council/tickets').where('currentStatus','in',['waiting','called','held','preparing','ready']).get();
      return { rows: rows.docs.map(d => ({id:d.id, number:d.data().queueOrder, name:d.data().studentName, status:d.data().currentStatus, menu:d.data().menuName})).sort((a,b)=>a.number-b.number) };
    }
    const ref = db.collection('info/booths/items').doc(boothId), booth = (await tx.get(ref)).data();
    if (!booth) throw new HttpsError('not-found','부스가 없습니다.');
    if (action === 'linkMerchant') {
      if (role !== 'admin1') deny();
      const uid = id(input.uid);
      const account = await profileRef(db, uid, tx);
      const old = (await tx.get(account)).data();
      if (old?.settlementBoothId === boothId) return {};
      if (!old || old.systemMerchant || normalizeRole(old.role) !== 'shop' || uid === 'reservation-system') deny();
      const linked = await tx.get(db.collection('info/booths/items').where('merchantUid','==',uid));
      if (linked.docs.some(doc => doc.id !== boothId)) throw new HttpsError('failed-precondition','이미 다른 부스에 연결된 계정입니다.');
      tx.update(account,{role:'settlement', systemMerchant:true, settlementBoothId:boothId});
      tx.update(ref,booth.merchantUid && booth.merchantUid !== uid
        ? {legacyMerchantUids:FieldValue.arrayUnion(uid)} : {merchantUid:uid});
      return {};
    }
    if (action === 'challenge' || action === 'enter') {
      if (role !== 'booth_rep' || !booth.managerUids?.includes(auth.uid)) deny();
      if (action === 'challenge') {
        tx.update(who, { boothChallenge:{ boothId, previous:auth.token.auth_time, since:Date.now() } });
      } else {
        const c = user.boothChallenge, t = auth.token.auth_time;
        if (!passedBoothChallenge(c, boothId, t, Date.now())) throw new HttpsError('failed-precondition','다시 본인 인증을 진행하세요.');
        tx.update(who, {boothSession:{ boothId, authTime:t }, boothChallenge:FieldValue.delete()});
      }
      return {};
    }
    const reservations = db.doc('reservation/'+boothId).collection('tickets');
    if (action === 'reserve') {
      if (session || !paymentRoles.includes(role) || !booth.visible) deny();
      if (booth.breakActive || booth.breakUntil > Date.now()) throw new HttpsError('failed-precondition','휴식 중인 부스입니다.');
      return joinBooth(tx, ref, booth, auth.uid, user.name, id(input.operationId), 'reservation');
    }
    const scope = boothStaffScope(user, auth, booth, boothId);
    if (!scope) deny();
    if (action === 'queue') {
      const rows = await tx.get(reservations.orderBy('number'));
      let activeCount = 0;
      return {rows: rows.docs.map(doc => {
        const {name, number, status} = doc.data();
        const eligible = classStates.includes(status) && ++activeCount <= processingWindow;
        return {id:doc.id, name, number, status:status === 'waiting' ? 'preparing' : status, next:eligible ? nextStatus[status] : null};
      })};
    }
    if (action === 'advance') {
      const row = reservations.doc(id(input.rowId));
      const old = (await tx.get(row)).data();
      const next = nextStatus[old?.status];
      if (!next || next !== input.next) throw new HttpsError('failed-precondition','예약 상태를 새로고침하세요.');
      const front = await tx.get(reservations.where('status','in',classStates).orderBy('number').limit(processingWindow));
      if (!front.docs.some(doc => doc.id === row.id)) throw new HttpsError('failed-precondition','현재 대기열의 앞 10팀까지 상태를 변경할 수 있습니다.');
      tx.update(row,{status:next,handledBy:auth.uid}); return {};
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
      const requested = input.items === undefined ? [{index:input.index,name:input.name,quantity:1}] : input.items;
      if (!Array.isArray(requested) || !requested.length || requested.length > 30) throw new HttpsError('invalid-argument','결제할 상품을 선택하세요.');
      if (booth.breakActive || booth.breakUntil > Date.now()) throw new HttpsError('failed-precondition','휴식 중인 부스입니다.');
      const indices = new Set();
      let amount = 0, quantity = 0;
      const items = requested.map(line => {
        if (!Number.isInteger(line?.index) || indices.has(line.index) || !Number.isSafeInteger(line.quantity) || line.quantity < 1) {
          throw new HttpsError('invalid-argument','상품과 수량을 확인하세요.');
        }
        indices.add(line.index);
        const product = booth.products?.[line.index];
        if (!product || product.name !== line.name || product.soldOut || !Number.isSafeInteger(product.price) || product.price < 1 ||
            (line.price !== undefined && line.price !== product.price)) {
          throw new HttpsError('failed-precondition','상품 정보를 새로고침하고 다시 선택하세요.');
        }
        amount += product.price * line.quantity;
        quantity += line.quantity;
        return {name:product.name,price:product.price,quantity:line.quantity};
      });
      const config = (await tx.get(db.doc('info/site'))).data() || {};
      if (!Number.isSafeInteger(amount) || amount < (config.minPayment || 1) || amount > (config.maxPayment || 1000000)) {
        throw new HttpsError('failed-precondition','합계가 결제 가능 금액 범위를 벗어났습니다.');
      }
      const productName = items.length === 1 ? items[0].name : items[0].name + ' 외 ' + (items.length - 1) + '종';
      const merchant = booth.merchantUid ? db.collection('users').doc(booth.merchantUid) : db.collection('users').doc();
      if (!booth.merchantUid) {
        tx.create(merchant,{name:booth.name,role:'settlement',status:'active',balance:0,systemMerchant:true});
        tx.update(ref,{merchantUid:merchant.id});
      }
      const order = db.collection('bank/checkout/orders').doc();
      tx.create(order,{shopUid:merchant.id,shopName:booth.name,festivalBoothId:boothId,productName,items,quantity,amount,status:'pending',createdAt:FieldValue.serverTimestamp(),expiresAt:Timestamp.fromMillis(Date.now()+180000)});
      return {orderId:order.id,shopId:merchant.id};
    }
    const accounts = [...new Set([booth.merchantUid,...(booth.legacyMerchantUids || [])].filter(Boolean))];
    if (action === 'sales') {
      const ledgers = await Promise.all(accounts.map(async uid => {
        const merchant = await tx.get(await profileRef(db, uid, tx));
        const sales = await tx.get(db.collection('bank/ledger/transactions').where('boothUid','==',uid));
        return {balance:merchant.get('balance') || 0,rows:sales.docs.map(d=>({id:d.id,amount:d.get('amount'),type:d.get('type'),memo:d.get('memo') || ''}))};
      }));
      return {balance:ledgers.reduce((sum,l)=>sum+l.balance,0),rows:ledgers.flatMap(l=>l.rows)};
    }
    if (action === 'refund') {
      const saleRef = db.collection('bank/ledger/transactions').doc(id(input.saleId)), sale = (await tx.get(saleRef)).data();
      if (sale?.type !== 'payment' || !accounts.includes(sale.boothUid)) deny();
      const job = db.collection('bank/ledger/cancellationRequests').doc(saleRef.id), existing = (await tx.get(job)).data();
      if (existing?.status === 'approved') return {};
      const merchant = db.collection('users').doc(sale.boothUid), payer = await profileRef(db, sale.payerUid, tx);
      const [m,p,config] = await tx.getAll(merchant,payer,db.doc('info/site'));
      if (!p.exists || config.data()?.refundEnabled === false || !Number.isSafeInteger(sale.amount) || sale.amount<=0 || m.data()?.balance<sale.amount) throw new HttpsError('failed-precondition','환불할 수 없습니다.');
      await reconcileBoothRefund(tx, db, saleRef.id, sale);
      const refund = db.collection('bank/ledger/transactions').doc();
      tx.update(merchant,{balance:FieldValue.increment(-sale.amount),lastTransactionId:refund.id});
      tx.update(payer,{balance:FieldValue.increment(sale.amount),lastTransactionId:refund.id});
      tx.set(job,{transactionId:saleRef.id,kind:'refund',shopUid:merchant.id,payerUid:sale.payerUid,amount:sale.amount,participantUids:[merchant.id,sale.payerUid],status:'approved',reversalTransactionId:refund.id,consentedBy:auth.uid,createdAt:FieldValue.serverTimestamp()},{merge:true});
      tx.create(refund,{type:'refund',originalTransactionId:saleRef.id,boothUid:merchant.id,boothName:booth.name,payerUid:sale.payerUid,amount:sale.amount,participantUids:[merchant.id,sale.payerUid],processedBy:auth.uid,createdAt:FieldValue.serverTimestamp()});
      return {};
    }
    throw new HttpsError('invalid-argument','알 수 없는 작업입니다.');
  });
});

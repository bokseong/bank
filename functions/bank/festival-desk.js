import {approveRefund,refundQueueRef} from './refund-queue.js';
import {handleDonation} from './onsite-donation.js';
import {operationalCall} from './service-health.js';
import {catalogProducts,legacyMatch,priceLine} from './booth-products.js';
import {pickupRefundUntil} from './no-show.js';
import {pickupPolicy} from './pickup-policy.js';
import { createHash } from 'node:crypto';
import {assignSettlement} from './booth-settlement.js';
import { readProfile } from './profile-path.js';
import { councilStaffRoles } from './bank-roles.js';
import { classStates, ownWaits, ticketDetails } from './booth-wait.js';
import { getFirestore, FieldPath, FieldValue, Timestamp, AggregateField } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { checkSession } from './operator-auth.js';
import { normalizeRole, paymentRoles, hasBoothSession, boothStaffScope, passedBoothChallenge, councilCatalogBooths, donationOperatorRoles } from './bank-roles.js';

const options = { region: 'asia-northeast3', enforceAppCheck: false };
const processingWindow = 10;
const nextStatus = {waiting:'picked_up', preparing:'ready', ready:'picked_up'};
function queueActions(row, scope, policy) {
  const {source, status} = row;
  const onsite = source === 'onsite';
  const booking = source === 'boothReservation';
  if (onsite || booking) {
    if (status === 'held') return {next:'picked_up', alternatives:scope === 'worker' ? [] : ['no_show']};
    if (status === 'no_show' && row.missedAt?.toMillis?.() <= Date.now() && Date.now() - row.missedAt.toMillis() < policy.noShowGraceSeconds*1000) {
      return {next:'picked_up', alternatives:[]};
    }
  }
  const next = nextStatus[status] || null;
  const canSetAside = scope !== 'worker' && (onsite || (booking && status === 'waiting'));
  return {next, alternatives:next && canSetAside ? ['held','no_show'] : []};
}
// 부스 직원이 누른 처리는 10분 안에, 가장 최근 것 하나만 되돌릴 수 있다. 현장 관리자는 본인이 누른 것만.
const undoWindow = 10 * 60000;
const undoStates = ['picked_up','ready','held','no_show'];
function undoable(row, uid, scope) {
  return !!row.undo && undoStates.includes(row.status) && typeof row.handledAt?.toMillis === 'function' &&
    Date.now() - row.handledAt.toMillis() <= undoWindow && (scope !== 'worker' || row.handledBy === uid);
}
const deny = () => { throw new HttpsError('permission-denied', '이 작업을 할 권한이 없습니다.'); };
function id(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new HttpsError('invalid-argument', '대상을 선택하세요.');
  return value;
}
// A ticket can cover several QR payments. Keep the buyer history and the
// merchant's pending requests in the same transaction as the ticket change.
async function syncTicketRefunds(tx,db,boothRef,row,ticket,uid,next) {
  if (!ticket.uid || ticket.free===true) return;
  const missed=next==='no_show';
  const orders=db.collection('bank/checkout/orders');
  const linked=await tx.get(orders.where('waitRowId','==',row.id));
  const candidates=linked.docs.filter(order=>order.get('festivalBoothId')===boothRef.id &&
    order.get('payerUid')===ticket.uid && order.get('transactionId'));
  // Older payments had no waitRowId. Check the original booth, buyer and
  // ticket lifetime before including a merged on-site payment.
  if (!candidates.length || (ticket.source==='onsite' &&
      (ticket.paymentCount==null || ticket.paymentCount>candidates.length))) {
    const prior=await tx.get(orders.where('payerUid','==',ticket.uid));
    const pointer=ticket.source==='onsite' && await tx.get(row.parent.parent.collection('customerTickets').doc(ticket.uid));
    for (const order of prior.docs) {
      if (order.get('source')==='onsiteDonation' || order.get('waitRowId') || !order.get('transactionId') || order.get('festivalBoothId')!==boothRef.id) continue;
      const booking=order.get('bookingUid');
      if ((booking ? order.id : 'payment-'+order.id)===row.id ||
        (!booking && pointer && pointer.get('rowId')===row.id &&
         order.get('paidAt')?.toMillis()>=ticket.createdAt?.toMillis())) candidates.push(order);
    }
  }
  if (!candidates.length) return;
  const ledger=db.collection('bank/ledger/transactions'), requests=db.collection('bank/ledger/cancellationRequests');
  const refs=candidates.flatMap(order=>{
    const id=order.get('transactionId');
    return [ledger.doc(id),requests.doc(id)];
  });
  const docs=await tx.getAll(...refs);
  for (const [i,order] of candidates.entries()) {
    const sale=docs[2*i],job=docs[2*i+1];
    if (sale.get('type')!=='payment' || sale.get('payerUid')!==ticket.uid ||
        sale.get('orderId')!==order.id) continue;
    if (job.get('status')==='approved') {
      if (ticket.status==='picked_up' && sale.get('reservationStatus')==='picked_up')
        throw new HttpsError('failed-precondition','수령 후 환불된 대기표는 되돌릴 수 없습니다.');
      continue;
    }
    tx.update(sale.ref,{reservationStatus:missed || next==='picked_up'?next:FieldValue.delete(),
      pickupAt:next==='picked_up'?FieldValue.serverTimestamp():FieldValue.delete()});
    const autoDeclined=job.get('status')==='declined' && job.get('pickupRowId')===row.id &&
      job.get('declineReason')===ticket.status;
    if (!autoDeclined && !(missed && job.get('status')==='awaiting_consent')) continue;
    tx.update(job.ref,missed ? {
      status:'declined',declinedBy:uid,declinedAt:FieldValue.serverTimestamp(),
      pickupRowId:row.id,declineReason:next
    } : {
      status:'awaiting_consent',declinedBy:FieldValue.delete(),declinedAt:FieldValue.delete(),
      pickupRowId:FieldValue.delete(),declineReason:FieldValue.delete()
    });
  }
  tx.set(boothRef.collection('staff').doc('refunds'),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
}

export const festivalDesk = operationalCall('festivalDesk',options, async request => {
  const auth = request.auth;
  if (!auth) deny();
  const db = getFirestore(), input = request.data || {}, action = input.action;

  if (action === 'refund') return approveRefund(db,auth,(input.boothId==='council-food' ? 'council' : id(input.boothId)),id(input.saleId));
  return db.runTransaction(async tx => {
    const actor = await readProfile(db, auth.uid, tx);
    const who = actor.ref;
    const user = actor.data();
    if (user?.status !== 'active' || (action === 'declineRefund' && user.withdrawalId)) deny();
    checkSession(user,auth);
    const role = normalizeRole(user.role);
    const session = hasBoothSession(user, auth);
    if (action === 'leave') {
      if (user.boothSession && !session) deny();
      tx.update(who, { boothSession: FieldValue.delete(), boothChallenge: FieldValue.delete() });
      return {};
    }
    if (action === 'own') {
      if (session || !paymentRoles.includes(role)) deny();
      const [rows, unpaid] = await Promise.all([
        ownWaits(db, db, auth.uid, true),
        db.collection('bank/checkout/orders').where('bookingUid','==',auth.uid).where('status','==','pending').get()
      ]);
      for (const doc of unpaid.docs) {
        const order = doc.data();
        if (order.expiresAt.toMillis() > Date.now()) rows.push({id:doc.id,boothId:order.festivalBoothId,
          ...ticketDetails(order),totalPrice:order.amount ?? null,paymentStatus:'pending',booth:order.shopName,shopId:order.shopUid,status:'payment_pending'});
      }
      return {rows};
    }
    if (action === 'choices') {
      if (!['admin1',...councilStaffRoles,'booth_rep'].includes(role)) deny();
      const booths = db.collection('info/booths/items');
      const query = councilStaffRoles.includes(role) ? booths.where(FieldPath.documentId(),'in',councilCatalogBooths)
        : role === 'admin1' ? booths : booths.where('managerUids','array-contains',auth.uid);
      const result = await tx.get(query);
      return { booths: result.docs.filter(d=>!d.get('archived') && (role==='admin1' || d.id!=='council-donate')).map(d => ({ id:d.id, name:d.data().name })) };
    }
    const boothId = (input.boothId==='council-food' ? 'council' : id(input.boothId));
    if (['onsiteQrSettings','setOnsiteQrEnabled','setQueueSettings','setBoothMode','cancelOnsiteOrder'].includes(action)) {
      const boothRef = db.doc('info/booths/items/'+boothId);
      const booth = (await tx.get(boothRef)).data();
      if (boothId !== 'council' && (!booth || booth.archived)) throw new HttpsError('not-found','부스가 없습니다.');
      // 관리자는 모든 부스, 부스 관리자는 부스 모드로 들어간 자기 부스, 축준위와 학생회는 학생회 부스만.
      if (!boothStaffScope(user,auth,booth,boothId)) deny();
      const ref = boothId === 'council' ? db.doc('reservation/council/settings/onsiteQr') : boothRef;
      if (boothId === 'council-donate') deny();
      if (action === 'cancelOnsiteOrder') {
        const orderRef = db.collection('bank/checkout/orders').doc(id(input.orderId));
        const order = (await tx.get(orderRef)).data();
        if (!order || order.issuerUid !== auth.uid ||
            (boothId === 'council' ? order.source !== 'councilOnsite' : order.source || order.festivalBoothId !== boothId)) deny();
        if (order.status === 'cancelled') return {status:'cancelled'};
        if (order.status !== 'pending') throw new HttpsError('failed-precondition','이미 처리된 주문입니다. 결제 내역을 확인하세요.');
        tx.update(orderRef,{status:'cancelled',cancelledAt:FieldValue.serverTimestamp()});
        tx.update(db.doc('bank/checkout/onsiteStatus/'+orderRef.id),{status:'cancelled'});
        return {status:'cancelled'};
      }
      const policy = boothId === 'council' ? (await tx.get(ref)).data() || {} : booth;
      const enabled = boothId === 'council' ? policy.onsiteQrEnabled === true : policy.onsiteQrEnabled !== false;
      if (action === 'onsiteQrSettings') return {enabled,reservationEnabled:policy.reservationEnabled !== false,alertAhead:policy.alertAhead ?? 1,acceptIssuedQr:policy.acceptIssuedQr !== false};
      const changedBy = boothId !== 'council' && {updatedBy:auth.uid,operatorChangedAt:FieldValue.serverTimestamp()};
      // 받을 방식을 한 번에 바꾼다. 휴식은 현장·예약 설정을 남겨 두어 끝나면 쉬기 전 방식으로 돌아간다.
      if (action === 'setBoothMode') {
        const {mode,minutes} = input;
        if (mode === 'rest') {
          if (boothId === 'council') throw new HttpsError('invalid-argument','학생회 먹거리 부스의 휴식은 예약 운영실에서 설정하세요.');
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new HttpsError('invalid-argument','쉴 시간을 1~1440분으로 입력하세요.');
          const breakUntil = Date.now()+minutes*60000;
          tx.set(ref,{breakActive:false,breakUntil,...changedBy},{merge:true});
          return {enabled,reservationEnabled:policy.reservationEnabled !== false,breakUntil};
        }
        if (!['all','onsite','book'].includes(mode)) throw new HttpsError('invalid-argument','부스 상태를 다시 선택하세요.');
        const onsiteQrEnabled = mode !== 'book', reservationEnabled = mode !== 'onsite';
        tx.set(ref,{onsiteQrEnabled,reservationEnabled,...(boothId !== 'council' && {breakActive:false,breakUntil:0}),...changedBy},{merge:true});
        return {enabled:onsiteQrEnabled,reservationEnabled,breakUntil:0};
      }
      if (action === 'setQueueSettings') {
        const {reservationEnabled,alertAhead,acceptIssuedQr} = input;
        const next = {...(reservationEnabled !== undefined && {reservationEnabled}),...(alertAhead !== undefined && {alertAhead}),
          ...(acceptIssuedQr !== undefined && boothId !== 'council' && {acceptIssuedQr})};
        if (!Object.keys(next).length) throw new HttpsError('invalid-argument','바꿀 설정을 선택하세요.');
        if (alertAhead !== undefined && (!Number.isInteger(alertAhead) || alertAhead < 1 || alertAhead > 99))
          throw new HttpsError('invalid-argument','알림 기준을 1~99팀으로 입력하세요.');
        if ([reservationEnabled,acceptIssuedQr].some(value=>value !== undefined && typeof value !== 'boolean'))
          throw new HttpsError('invalid-argument','설정값을 확인하세요.');
        if (reservationEnabled === false && !enabled) throw new HttpsError('failed-precondition','먼저 현장 QR 결제를 켜세요.');
        tx.set(ref,{...next,...changedBy},{merge:true});
        return next;
      }
      if (typeof input.enabled !== 'boolean') throw new HttpsError('invalid-argument','현장 QR 결제 허용 여부를 선택하세요.');
      tx.set(ref,{onsiteQrEnabled:input.enabled,...changedBy},{merge:true});
      return {enabled:input.enabled};
    }
    const policyRef=db.doc('reservation/council/settings/event');
    if (boothId === 'council') {
      if (['refundInbox','declineRefund'].includes(action)) {
        if (!boothStaffScope(user, auth, null, boothId) || user.withdrawalId) deny();
        return handleSales(tx,db,auth,input,db.doc('info/booths/items/council'),
          {name:'학생회 먹거리 부스',merchantUid:'reservation-system'},true);
      }
      if (action !== 'queue' || !boothStaffScope(user, auth, null, boothId)) deny();
      const tickets = getFirestore().collection('reservation/council/tickets');
      // 미수령 팀은 늦게 와도 수령할 수 있게 최근 것만 함께 돌려준다.
      const policy=pickupPolicy((await tx.get(policyRef)).data());
      const [rows, missed] = await Promise.all([
        tickets.where('currentStatus','in',['waiting','called','held','preparing','ready']).get(),
        tickets.where('currentStatus','==','no_show').get(),
      ]);
      const recent = missed.docs.filter(d => Date.now() - (d.data().missedAt?.toMillis?.() || 0) < policy.noShowListSeconds*1000);
      return { ...policy,serverNow:Date.now(),rows: [...rows.docs, ...recent].map(d => { const t = d.data(); return {...ticketDetails(t), id:d.id, number:t.queueOrder, reservationNo:t.reservationNo || '', name:t.studentName, status:t.currentStatus, missedAt:t.missedAt?.toMillis?.() || null}; }).sort((a,b)=>a.number-b.number) };
    }
    const ref = db.collection('info/booths/items').doc(boothId), booth = (await tx.get(ref)).data();
    if (!booth) throw new HttpsError('not-found','부스가 없습니다.');
    if (booth.archived && !['sales','refundInbox','declineRefund','queue','advance','undo','cancelPending','cancelFree'].includes(action))
      throw new HttpsError('failed-precondition','운영이 종료된 부스입니다.');
    if (['donationIssue','donationInspect','donationState'].includes(action)) {
      return handleDonation({tx,db,ref,booth,user,auth,input});
    }
    if (boothId==='council-donate' && action==='sales') {
      if (!donationOperatorRoles.includes(role) || user.withdrawalId || user.systemMerchant) deny();
      return handleSales(tx,db,auth,input,ref,booth,false);
    }
    if (boothId==='council-donate' && role!=='admin1' && !['reserve','catalog'].includes(action)) deny();
    if (boothId==='council-donate' && !['challenge','enter','sales','refundInbox','declineRefund'].includes(action))
      throw new HttpsError('failed-precondition','전용 기부 부스에서는 현장 기부 QR을 이용하세요.');
    if (action === 'linkMerchant') {
      if (role !== 'admin1') deny();
      const uid = id(input.uid);
      const account = await readProfile(db, uid, tx);
      const old = account.data();
      if (old?.settlementBoothId === boothId) return {};
      if (!old || old.systemMerchant || normalizeRole(old.role) !== 'shop' || uid === 'reservation-system') deny();
      const linked = await tx.get(db.collection('info/booths/items').where('merchantUid','==',uid));
      if (linked.docs.some(doc => doc.id !== boothId)) throw new HttpsError('failed-precondition','이미 다른 부스에 연결된 계정입니다.');
      if (!booth.merchantUid) {
        await assignSettlement(tx, db, ref, booth, account);
        return {};
      }
      tx.update(account.ref,{role:'settlement', systemMerchant:true, settlementBoothId:boothId});
      if (booth.merchantUid !== uid) tx.update(ref,{legacyMerchantUids:FieldValue.arrayUnion(uid)});
      return {};
    }
    if (action === 'challenge' || action === 'enter') {
      // 관리자는 어느 부스든, 부스 관리자는 배정된 부스만 부스 모드로 들어간다.
      if (role !== 'admin1' && (role !== 'booth_rep' || !booth.managerUids?.includes(auth.uid))) deny();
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
    const booking = action === 'reserve';
    if (booking || action === 'catalog') {
      if (session || !paymentRoles.includes(role) || !booth.visible || user.withdrawalId) deny();
      const paused = booth.breakActive || booth.breakUntil > Date.now();
      const site = action === 'catalog' ? await tx.get(db.doc('info/site')) : null;
      const awaitingProducts=['council-photo','council-keyring'].includes(boothId) && !booth.products?.length;
      if (action === 'catalog') return {
        awaitingProducts,onsiteOnly:booth.reservationEnabled===false,boothName:booth.name, acceptingNow:booth.reservationEnabled!==false && !awaitingProducts && site.get('festivalEnded')!==true && !paused && site.get('paymentStops')?.[boothId]!==true && site.get('systemOpen') !== false && site.get('reservationsEnabled') !== false && site.get('paymentsEnabled') !== false,
        menus:catalogProducts(booth.products).map((p,index)=>({id:String(index), productId:p.productId, name:p.name, price:p.price,
          description:p.description || '', optionGroups:p.optionGroups || [], paused:p.soldOut ? {label:'품절'} : null}))
      };
      if (awaitingProducts) throw new HttpsError('failed-precondition','관리자가 예약 상품과 가격을 등록하면 접수를 시작합니다.');
      if (paused) throw new HttpsError('failed-precondition','휴식 중인 부스입니다.');
    }
    if (action === 'cancelPending') {
      if (session || !paymentRoles.includes(role)) deny();
      const order = db.collection('bank/checkout/orders').doc(id(input.rowId));
      const pendingOrder = (await tx.get(order)).data();
      if (!pendingOrder || pendingOrder.bookingUid !== auth.uid || pendingOrder.festivalBoothId !== boothId) deny();
      if (pendingOrder.status === 'cancelled') return {};
      if (pendingOrder.status !== 'pending') throw new HttpsError('failed-precondition','결제 상태를 다시 확인하세요.');
      const guard = db.doc('reservation/'+boothId).collection('bookingLimits').doc(auth.uid);
      const limits = (await tx.get(guard)).data();
      if (limits) tx.update(guard,{pending:limits.pending.filter(entry=>entry.id !== order.id)});
      tx.update(order,{status:'cancelled'});
      return {};
    }
    if (action === 'cancelFree') {
      if (session || !paymentRoles.includes(role)) deny();
      const row = reservations.doc(id(input.rowId));
      const ticket = (await tx.get(row)).data();
      if (!ticket || ticket.uid !== auth.uid) deny();
      if (!ticket.free || !['waiting','held'].includes(ticket.status)) throw new HttpsError('failed-precondition','취소 가능한 무료 예약만 선택하세요.');
      tx.update(row,{status:'cancelled',handledBy:auth.uid});
      return {};
    }
    const scope = boothStaffScope(user, auth, booth, boothId);
    if (!booking && !scope) deny();
    if (action === 'queue') {
      const live = await tx.get(reservations.where('status','in',[...classStates,'held']).orderBy('number'));
      const policy=pickupPolicy((await tx.get(policyRef)).data());
      const recent = await tx.get(reservations.where('handledAt','>=',Timestamp.fromMillis(Date.now()-Math.max(undoWindow,policy.noShowListSeconds*1000))));
      const rows = {docs:[...new Map([...live.docs,...recent.docs].map(snap=>[snap.id,snap])).values()]
        .sort((a,b)=>a.get('number')-b.get('number'))};
      let activeCount = 0;
      return {...policy,serverNow:Date.now(),rows: rows.docs.map(doc => {
        const row = doc.data();
        const {name, number, status, missedAt} = row;
        const outsideWindow = classStates.includes(status) && ++activeCount > processingWindow;
        const actions = outsideWindow ? {next:null, alternatives:[]} : queueActions(row, scope, policy);
        const undo = undoable(row, auth.uid, scope) ? {handledAt:row.handledAt.toMillis(), previous:row.undo.status} : {};
        return {...ticketDetails(row), id:doc.id, name, number, reservationNo:row.reservationNo || null, ...actions, ...undo, onsite:row.source === 'onsite', status, missedAt:missedAt?.toMillis?.() || null};
      })};
    }
    if (action === 'advance') {
      const row = reservations.doc(id(input.rowId));
      const old = (await tx.get(row)).data();
      const requested = input.next;
      const policy=old?.status==='no_show' ? pickupPolicy((await tx.get(policyRef)).data()) : null;
      const {next, alternatives} = queueActions(old || {}, scope, policy);
      if (!requested || (requested !== next && !alternatives.includes(requested))) throw new HttpsError('failed-precondition','예약 상태를 새로고침하세요.');
      if (classStates.includes(old.status)) {
        const front = await tx.get(reservations.where('status','in',classStates).orderBy('number').limit(processingWindow));
        if (!front.docs.some(doc => doc.id === row.id)) throw new HttpsError('failed-precondition','앞 10팀까지 처리할 수 있습니다.');
      }
      // 되돌리기를 위해 바로 앞 상태만 남긴다. 다시 처리하면 덮어써서 가장 최근 처리만 되돌릴 수 있다.
      if (['picked_up','no_show'].includes(requested)) await syncTicketRefunds(tx,db,ref,row,old,auth.uid,requested);
      tx.update(row,{status:requested,handledBy:auth.uid,handledAt:FieldValue.serverTimestamp(),
        undo:{status:old.status, missedAt:old.missedAt || null},
        ...(requested === 'no_show' ? {missedAt:FieldValue.serverTimestamp()} : {})}); return {};
    }
    if (action === 'undo') {
      const row = reservations.doc(id(input.rowId));
      const old = (await tx.get(row)).data();
      // 화면에 보인 처리 결과 그대로일 때만 되돌린다. 그사이 다른 직원이 바꿨으면 거절한다.
      if (!old || old.status !== input.status || !undoable(old, auth.uid, scope)) throw new HttpsError('failed-precondition','이미 바뀐 예약이에요. 새로고침하세요.');
      if (['picked_up','no_show'].includes(old.status)) await syncTicketRefunds(tx,db,ref,row,old,auth.uid,old.undo.status);
      tx.update(row,{status:old.undo.status, missedAt:old.undo.missedAt, handledBy:auth.uid, handledAt:FieldValue.delete(), undo:FieldValue.delete()});
      return {};
    }
    if (!booking && scope === 'worker' && !['products','order'].includes(action)) deny();
    if (action === 'products') return { products:catalogProducts(booth.products) };
    if (action === 'stock') {
      const index = input.index;
      const catalog = catalogProducts(booth.products);
      if (!Number.isInteger(index) || !catalog[index] || catalog[index].name !== input.name ||
          (input.productId != null ? catalog[index].productId !== input.productId : legacyMatch(catalog,input) !== catalog[index])) throw new HttpsError('failed-precondition','상품을 다시 선택하세요.');
      const products = catalog.map((p,i)=>i===index ? {...p,soldOut:input.soldOut===true}:p);
      tx.update(ref,{products,updatedBy:auth.uid,operatorChangedAt:FieldValue.serverTimestamp()});return {};
    }
    if (action === 'rest') {
      if (!Number.isInteger(input.minutes) || input.minutes < 0 || input.minutes > 1440) throw new HttpsError('invalid-argument','0~1440분을 입력하세요.');
      tx.update(ref,{updatedBy:auth.uid,operatorChangedAt:FieldValue.serverTimestamp(),breakActive:false,breakUntil:Date.now()+input.minutes*60000});return {};
    }
    if (action === 'order' || booking) {
      if (!booking && booth.onsiteQrEnabled === false) throw new HttpsError('failed-precondition','현장 QR 결제가 중지되었습니다.');
      const orders = db.collection('bank/checkout/orders');
      const key = booking ? createHash('sha256').update(JSON.stringify([auth.uid, boothId, id(input.operationId)])).digest('hex') : null;
      const onsiteKey = !booking && input.operationId != null
        ? createHash('sha256').update(JSON.stringify(['onsite',auth.uid,boothId,id(input.operationId)])).digest('hex') : null;
      const order = key || onsiteKey ? orders.doc(key || onsiteKey) : orders.doc();
      const prior = key || onsiteKey ? (await tx.get(order)).data() : null;
      const fingerprint = onsiteKey ? createHash('sha256').update(JSON.stringify(input.items ?? [input.index,input.productId,input.name])).digest('hex') : null;
      if (prior && !booking) {
        if (prior.fingerprint !== fingerprint || prior.status !== 'pending' || prior.expiresAt.toMillis() <= Date.now())
          throw new HttpsError('already-exists','기존 주문 상태를 확인한 뒤 새로 발급하세요.');
        return {orderId:order.id,shopId:prior.shopUid,amount:prior.amount,expiresAt:prior.expiresAt.toMillis()};
      }
      if (booking && booth.reservationEnabled === false) throw new HttpsError('failed-precondition','현장 결제만 가능합니다.');
      // 연장 후에도 동일한 주문 ID와 현재 유효한 만료 시각을 돌려준다.
      if (prior) return {...prior.bookingResult, expiresAt:prior.expiresAt.toMillis()};
      const config = (await tx.get(db.doc('info/site'))).data() || {};
      if (config.festivalEnded === true || config.systemOpen === false || config.paymentStops?.[boothId]===true || config.paymentsEnabled === false || (booking && config.reservationsEnabled === false)) throw new HttpsError('failed-precondition','운영이 중지되었습니다.');
      if (!booking && config.onsitePaymentsEnabled === false) throw new HttpsError('failed-precondition','관리자가 전체 현장 결제를 중지했습니다.');
      const guard = booking ? db.doc('reservation/'+boothId).collection('bookingLimits').doc(auth.uid) : null;
      const recent = guard ? (await tx.get(guard)).data() : null;
      const now = Date.now();
      const pending = (recent?.pending || []).filter(entry => entry.until > now);
      if (booking && now - (recent?.lastAt || 0) < 15000) throw new HttpsError('resource-exhausted','15초 뒤 다시 예약하세요.');

      const catalog = catalogProducts(booth.products);
      const requested = input.items === undefined ? [{index:input.index,productId:input.productId,name:input.name,quantity:1}] : input.items;
      if (!Array.isArray(requested) || !requested.length || requested.length > (booking ? 10 : 30)) throw new HttpsError('invalid-argument','결제할 상품을 선택하세요.');
      if (booth.breakActive || booth.breakUntil > Date.now()) throw new HttpsError('failed-precondition','휴식 중인 부스입니다.');
      const lineKeys = new Set();
      let amount = 0, quantity = 0;
      const items = requested.map(line => {
        if (!Number.isInteger(line?.index) || !Number.isSafeInteger(line.quantity) || line.quantity < 1 || (booking && line.quantity > 10)) {
          throw new HttpsError('invalid-argument','상품과 수량을 확인하세요.');
        }
        const product = catalog[line.index];
        if (!product || (line.productId != null ? product.productId !== line.productId : legacyMatch(catalog,line) !== product) ||
            product.name !== line.name || product.soldOut || !Number.isSafeInteger(product.price) || product.price < 0 ||
            ((booking || line.price !== undefined) && line.price !== product.price)) {
          throw new HttpsError('failed-precondition','상품 정보를 새로고침하고 다시 선택하세요.');
        }
        // 가격은 서버가 저장된 옵션 추가금으로 다시 계산한다. 같은 메뉴도 옵션이 다르면 다른 줄이다.
        const priced = priceLine(product, line.choices);
        const lineKey = line.index + ':' + priced.key;
        if (lineKeys.has(lineKey)) throw new HttpsError('invalid-argument','상품과 수량을 확인하세요.');
        lineKeys.add(lineKey);
        amount += priced.price * line.quantity;
        quantity += line.quantity;
        return {productId:product.productId,name:priced.name,price:priced.price,quantity:line.quantity,
          ...(!booking && product.optionGroups?.length && {choiceKey:priced.key}),
          ...(priced.options.length ? {baseName:product.name,options:priced.options} : {})};
      });
      if (booking && (quantity > 30 || amount > 500000)) throw new HttpsError('invalid-argument','한 예약의 수량 또는 금액 한도를 넘었습니다.');
      if (booking && pending.length >= 3) throw new HttpsError('resource-exhausted','미결제 예약은 최대 3건입니다.');
      if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(amount) || (amount > 0 && amount < (config.minPayment || 1)) || amount > (config.maxPayment || 1000000)) {
        throw new HttpsError('failed-precondition','합계가 결제 가능 금액 범위를 벗어났습니다.');
      }
      const productName = items.length === 1 ? items[0].name : items[0].name + ' 외 ' + (items.length - 1) + '종';
      const merchantUid = await assignSettlement(tx, db, ref, booth);
      const qrSeconds = Number(config.qrExpirySeconds);
      const until = now + (booking ? 300000 : (Number.isInteger(qrSeconds) && qrSeconds >= 60 && qrSeconds <= 300 ? qrSeconds : 180) * 1000);
      const result = {orderId:order.id,shopId:merchantUid,expiresAt:until};
      // catalogProducts derives the same legacy IDs on every read. Persist them only on a catalog edit.
      if (booking) tx.set(guard,{lastAt:now,pending:[...pending,{id:order.id,until}]});
      if (onsiteKey) {
        result.amount = amount;
        tx.create(db.doc('bank/checkout/onsiteStatus/'+order.id),{issuerUid:auth.uid,status:'pending'});
      }
      tx.create(order,{...(onsiteKey && {issuerUid:auth.uid,fingerprint}),...(booking ? {source:'boothReservation',bookingUid:auth.uid,bookingResult:result} : {}),shopUid:merchantUid,shopName:booth.name,festivalBoothId:boothId,productName,items,quantity,amount,status:'pending',createdAt:FieldValue.serverTimestamp(),expiresAt:Timestamp.fromMillis(until)});
      return result;
    }
    return handleSales(tx,db,auth,input,ref,booth,false);
  });
});

async function handleSales(tx,db,auth,input,ref,booth,council) {
  const action=input.action;
  const accounts = [...new Set([booth.merchantUid,...(booth.legacyMerchantUids || [])].filter(Boolean))];
  const ledger = db.collection('bank/ledger/transactions');
  const requests = db.collection('bank/ledger/cancellationRequests');
  const inbox = ref.collection('staff').doc('refunds');
  async function studentNumber(sale) {
    if (typeof sale.buyerStudentId === 'string') return sale.buyerStudentId;
    if (!sale.payerUid) return '';
    return String((await readProfile(db,sale.payerUid,tx)).get('studentId') || '');
  }
  if (action === 'refundInbox') {
    const pending = await Promise.all(accounts.map(uid => tx.get(requests.where('shopUid','==',uid)
      .where('status','==','awaiting_consent').limit(15))));
    const documents = pending.flatMap(result => result.docs).slice(0,15);
    const rows = await Promise.all(documents.map(async document => {
      const [sale,queued] = await tx.getAll(ledger.doc(document.id),refundQueueRef(db,document.id));
      return {id:document.id,queued:queued.exists,amount:document.get('amount'),studentId:await studentNumber(sale.data() || {}),
        kind:document.get('kind'),memo:sale.get('memo') || ''};
    }));
    return {rows};
  }
  if (action === 'sales') {
    const cursor = input.after ? await tx.get(ledger.doc(id(input.after))) : null;
    if (cursor && (!cursor.exists || !accounts.includes(cursor.get('boothUid')))) deny();
    const groups = await Promise.all(accounts.map(async uid => {
      const merchant = await readProfile(db,uid,tx);
      let query = ledger.where('boothUid','==',uid).orderBy('createdAt','desc');
      if (cursor) query = query.startAfter(cursor);
      const [sales,count,products] = await Promise.all([tx.get(query.limit(16)),
        ledger.where('boothUid','==',uid).where('type','==','payment').count().get(),
        db.collection('bank/checkout/orders').where('shopUid','==',uid).where('status','==','paid')
          .aggregate({units:AggregateField.sum('quantity')}).get()]);
      return {balance:merchant.get('balance') || 0,count:count.data().count,units:products.data().units || 0,docs:sales.docs};
    }));
    const sorted = groups.flatMap(group=>group.docs).sort((a,b)=>{
      const x=a.get('createdAt'), y=b.get('createdAt');
      return y.seconds-x.seconds || y.nanoseconds-x.nanoseconds || (a.id<b.id ? 1 : -1);
    });
    const rows = await Promise.all(sorted.slice(0,15).map(async doc=>{
      const sale = doc.data();
      const [reversal,queued] = sale.type==='payment'
        ? await tx.getAll(requests.doc(doc.id),refundQueueRef(db,doc.id)) : [];
      return {id:doc.id,reservationNo:sale.reservationNo || null,donationNo:sale.donationNo || null,nonRefundable:sale.nonRefundable===true,amount:sale.amount,type:sale.type,memo:sale.memo || '',studentId:await studentNumber(sale),
        refundStatus:queued?.exists ? 'queued' : reversal?.get('status') || null,
        refundUntil:pickupRefundUntil(sale),
        pickupDeclined:sale.reservationStatus==='picked_up' || reversal?.get('declineReason')==='picked_up',
        missed:sale.reservationStatus==='no_show' || reversal?.get('declineReason')==='no_show'};
    }));
    return {balance:groups.reduce((n,g)=>n+g.balance,0),count:groups.reduce((n,g)=>n+g.count,0),
      units:groups.reduce((n,g)=>n+g.units,0),rows,next:sorted.length>15 ? rows.at(-1).id : null};
  }
  if (action === 'declineRefund') {
    const saleRef = db.collection('bank/ledger/transactions').doc(id(input.saleId)), sale = (await tx.get(saleRef)).data();
    if (sale?.type !== (council?'reservation_payment':'payment') || !accounts.includes(sale.boothUid)) deny();
    const job = db.collection('bank/ledger/cancellationRequests').doc(saleRef.id), existing = (await tx.get(job)).data();
    if (existing?.status === 'approved') return {status:'already_refunded'};
    if (existing?.status==='processing') return {status:'processing'};
    if (existing && existing.status!=='awaiting_consent') throw new HttpsError('failed-precondition','이미 처리된 요청입니다.');
    if (sale.payerUid===auth.uid || (existing && (existing.shopUid!==sale.boothUid ||
        existing.payerUid!==sale.payerUid || existing.amount!==sale.amount))) deny();
    if (council && (existing?.channel!=='reservation' || existing.reservationId!==sale.reservationId)) deny();
    if (existing?.status !== 'awaiting_consent') throw new HttpsError('failed-precondition','처리할 요청이 없습니다.');
    if ((await tx.get(refundQueueRef(db,saleRef.id))).exists) throw new HttpsError('failed-precondition','승인 처리 중입니다.');
    tx.update(job,{status:'declined',shopConsent:false,declinedBy:auth.uid,declinedAt:FieldValue.serverTimestamp()});
    tx.set(inbox,{updatedAt:FieldValue.serverTimestamp()},{merge:true});
    return {status:'declined'};
  }
  throw new HttpsError('invalid-argument','알 수 없는 작업입니다.');
}

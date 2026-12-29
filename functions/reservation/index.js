import { onInit } from 'firebase-functions/v2';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getDatabase } from 'firebase-admin/database';
import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { normalizeName, normalizeReservationAccessCode, csvRows, koreaDate, PAUSE_REASONS, pauseLabel, activePauses } from './lib.js';
import { MENU_ITEMS, availableMenuItems, findMenu } from './menu.js';

if (!getApps().length) {
  const demoProject = process.env.GCLOUD_PROJECT?.startsWith('demo-') && process.env.GCLOUD_PROJECT;
  initializeApp(demoProject ? {databaseURL: `https://${demoProject}-default-rtdb.firebaseio.com`} : process.env.FIREBASE_CONFIG ? undefined : {
    databaseURL: 'https://hs-bokseong-default-rtdb.asia-southeast1.firebasedatabase.app'
  });
}
const runtime = { serviceAccount: 'festival-runtime@hs-bokseong.iam.gserviceaccount.com', region: 'asia-northeast3', maxInstances: 20, timeoutSeconds: 60 };
const httpOptions = { ...runtime, invoker: 'public' };

function checkedCall(options, handler) {
  if (typeof options === 'function') return onCall({ ...httpOptions, enforceAppCheck: false }, options);
  return onCall({ ...httpOptions, ...options, enforceAppCheck: false }, handler);
}

const db = getFirestore();
// During the production cutover old revisions drain before the new layout opens.
// onInit retries on failure and only caches a successful check per instance.
onInit(async () => {
  if (process.env.K_SERVICE && process.env.GCLOUD_PROJECT === 'hs-bokseong') {
    const layout = await db.doc('info/internal').get();
    if (layout.get('layoutReady') !== true) {
      throw new HttpsError('unavailable', '데이터 이전 점검 중입니다. 잠시 후 다시 시도해 주세요.');
    }
  }
});
const QUEUED = ['waiting', 'called', 'held'];
const ACTIVE = [...QUEUED, 'preparing', 'ready'];
// 줄에 서 있는 상태. 보류(held)는 줄에서 빠져 따로 모아 두고 아무 때나 처리한다.
const IN_LINE = ACTIVE.filter((status) => status !== 'held');
// 직원은 줄 앞에서부터 이만큼의 팀 안에서는 순서와 상관없이 처리할 수 있다.
const PROCESS_WINDOW = 10;
const SETTINGS_REF = db.doc('reservation/council/settings/event');
const BANK_CHECKOUT_URL = 'https://asia-northeast3-hs-bokseong.cloudfunctions.net/createReservationCheckout';
const paymentRuntime = 'festival-payments@hs-bokseong.iam.gserviceaccount.com';
const reservationPaymentSecret = defineSecret('RESERVATION_PAYMENT_SHARED_SECRET');
const rtdb = getDatabase();

const DEFAULT_SETTINGS = {
  eventName: '2026 복성고 학술문화제',
  serviceName: '학생회 먹거리 부스',
  reservationStartAt: Timestamp.fromDate(new Date('2026-11-20T03:30:00.000Z')),
  reservationEndAt: Timestamp.fromDate(new Date('2026-11-20T07:30:00.000Z')),
  // A newly initialized project must never accept orders before an admin sets
  // the event window explicitly.
  acceptingReservations: false,
  notice: '',
  breakActive: false,
  breakReason: null,
  breakStartedAt: null,
  breakPlannedEndAt: null,
  breakEndedAt: null,
  noShowGraceSeconds: 60,
  noShowListSeconds: 180,
  maxHoldCount: 2,
  updatedAt: FieldValue.serverTimestamp()
};

function signPaymentPayload(timestamp, body) {
  return createHmac('sha256', reservationPaymentSecret.value()).update(`${timestamp}.${body}`).digest('hex');
}

function safeSignatureEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8'), b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function verifyBankCallback(request) {
  if (request.method !== 'POST') throw new HttpsError('invalid-argument', 'POST 요청만 허용됩니다.');
  const timestamp = String(request.get('x-reservation-timestamp') || '');
  const timestampNumber = Number(timestamp);
  if (!Number.isSafeInteger(timestampNumber) || Math.abs(Date.now() - timestampNumber) > 5 * 60 * 1000) throw new HttpsError('permission-denied', '만료된 결제 확인 요청입니다.');
  const rawBody = Buffer.isBuffer(request.rawBody) ? request.rawBody.toString('utf8') : JSON.stringify(request.body || {});
  if (!safeSignatureEqual(request.get('x-reservation-signature'), signPaymentPayload(timestamp, rawBody))) throw new HttpsError('permission-denied', '결제 확인 서명을 검증하지 못했습니다.');
  return request.body || {};
}

function requireAuth(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  if (request.auth.token?.email_verified !== true)
    throw new HttpsError('permission-denied', '이메일 인증 후 이용해 주세요.');
  return request.auth;
}

async function ensureSettings() {
  const snapshot = await SETTINGS_REF.get();
  if (snapshot.exists) {
    // 예전 기본 이름으로 저장된 설정은 새 이름으로 한 번 바꾼다. 관리자가 따로 정한 이름은 건드리지 않는다.
    if (snapshot.get('serviceName') !== '학생회 부스') return snapshot.data();
    const { serviceName } = DEFAULT_SETTINGS;
    // 읽은 뒤 설정이 바뀌었으면 덮어쓰지 않는다. 다음 조회 때 다시 시도한다.
    await SETTINGS_REF.update({ serviceName }, { lastUpdateTime: snapshot.updateTime })
      .catch((error) => console.warn('service name rename skipped', error.code));
    return { ...snapshot.data(), serviceName };
  }
  await SETTINGS_REF.set(DEFAULT_SETTINGS);
  return (await SETTINGS_REF.get()).data();
}

function staffRole(role) {
  if (role === 'admin2' || role === 'field_admin') return 'support';
  return role === 'admin3' ? 'council' : role;
}
async function bankIdentity(request, tx) {
  const user = requireAuth(request);
  const db = getFirestore();
  const read = ref => tx ? tx.get(ref) : ref.get();
  const route = await read(db.collection('users/_directory/profileIds').doc(user.uid));
  const snap = await read(db.collection('users').doc(route.get('profileId') || user.uid));
  const data = (snap.get('uid') || snap.id) === user.uid ? snap.data() : null;
  if (data?.status !== 'active' || data.withdrawalId || data.systemMerchant)
    throw new HttpsError('permission-denied', '활성 은행 계정이 필요합니다.');
  const passkey = user.token?.passkeyLogin;
  if (passkey && (user.token.firebase?.sign_in_provider!=='custom' || passkey!==data.passkeyId ||
      staffRole(user.token.passkeyRole)!==staffRole(data.role) || data.passkeyLockedAt))
    throw new HttpsError('permission-denied','계정 보안 설정을 확인하고 다시 로그인하세요.');
  return { ...data, role: data.role === 'class_rep' ? 'booth_rep' : staffRole(data.role), uid: user.uid };
}
async function customerIdentity(request, tx) {
  const bank = await bankIdentity(request, tx);
  if (!['member','teacher','student','booth_rep','admin1','admin','support','council'].includes(bank.role) ||
      (bank.boothSession && bank.boothSession.authTime === request.auth.token.auth_time)) {
    throw new HttpsError('permission-denied', '고객 예약을 이용할 수 없는 계정 또는 모드입니다.');
  }
  return bank;
}
function ownedBy(row, user) {
  return row.customerUid ? row.customerUid === user.uid :
    Boolean(user.studentId) && row.studentIdNormalized === String(user.studentId) && row.studentName === user.name;
}
async function getProfile(request, role = 'admin', openSession = false) {
  const bank = await bankIdentity(request);
  const admin = ['admin1','admin'].includes(bank.role);
  const councilWorker = ['support','council'].includes(bank.role);
  if (!admin && !(role === 'field' && councilWorker)) throw new HttpsError('permission-denied', '예약 운영 권한이 없습니다.');
  if (openSession && admin) {
    await db.runTransaction(async tx => {
      const ref = db.doc('reservation/council/bankAccess/' + bank.uid);
      await tx.get(ref);
      const latest = await bankIdentity(request, tx);
      if (!['admin1','admin'].includes(latest.role)) throw new HttpsError('permission-denied','관리자 권한이 필요합니다.');
      tx.set(ref,{unifiedAdmin:true},{merge:true});
    });
  }
  return { uid: bank.uid, name: bank.name, role: admin ? 'admin' : 'staff', active: true };
}


function parseOperationId(value) {
  const id = String(value || '');
  if (!/^[0-9a-f-]{20,64}$/i.test(id)) throw new HttpsError('invalid-argument', '올바른 operationId가 필요합니다.');
  return id;
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function recoveryCodeForToken(token) {
  // A code is shown only to the reservation creator and is stored as a hash.
  // It is deterministic so a retried create request returns the same code.
  return createHash('sha256').update(`reservation-recovery:${token}`).digest('hex').slice(0, 16).toUpperCase();
}

function eventTimeMillis(value, fallback) {
  const milliseconds = value?.toMillis?.();
  return Number.isFinite(milliseconds) ? milliseconds : fallback;
}

function reservationWindow(settings, now) {
  const start = eventTimeMillis(settings.reservationStartAt, NaN);
  const end = eventTimeMillis(settings.reservationEndAt, NaN);
  const open = settings.acceptingReservations === true && !settings.breakActive && start <= now && now < end;
  return { start, end, open };
}

function requireBankPaymentUrl(value) {
  let url;
  try { url = new URL(String(value)); }
  catch { throw new HttpsError('failed-precondition', '결제 페이지 주소가 올바르지 않습니다.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'bokseong.github.io' || !url.pathname.startsWith('/bank/')) {
    throw new HttpsError('failed-precondition', '허용되지 않은 결제 페이지 주소입니다.');
  }
  return url.toString();
}

function publicReservation(id, data) {
  return {
    id,
    reservationNo: data.reservationNo,
    studentIdNormalized: data.studentIdNormalized,
    studentName: data.studentName,
    menuName: data.menuName || null,
    menuPrice: Number(data.menuPrice || 0),
    items: Array.isArray(data.items) ? data.items.map((item) => ({
      menuId: item.menuId,
      name: item.name,
      price: Number(item.price || 0),
      quantity: Number(item.quantity || 0),
      subtotal: Number(item.subtotal || 0)
    })) : [],
    itemCount: Number(data.itemCount || 1),
    currentStatus: data.currentStatus,
    paymentStatus: data.paymentStatus || null,
    paidWithPoints: data.paymentStatus === 'paid' && Boolean(data.paymentTransactionId),
    teamsAhead: data.teamsAhead ?? 0,
    holdCount: data.holdCount ?? 0,
    requiredCookUids: Array.isArray(data.requiredCookUids) ? data.requiredCookUids.length : 0,
    completedCookUids: Array.isArray(data.completedCookUids) ? data.completedCookUids.length : 0,
    cancelMemo: data.cancelMemo || null,
    missedAt: data.missedAt?.toDate?.().toISOString() || null,
    cookingStartedAt: data.cookingStartedAt?.toDate?.().toISOString() || null,
    cookingCompletedAt: data.cookingCompletedAt?.toDate?.().toISOString() || null,
    createdAt: data.createdAt?.toDate?.().toISOString() || null
  };
}

function normalizeOrderItems(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) {
    throw new HttpsError('invalid-argument', '메뉴는 1–10종류까지 선택할 수 있습니다.');
  }
  const seen = new Set();
  const items = value.map((raw) => {
    const menuId = String(raw?.menuId || '').trim();
    const quantity = Number(raw?.quantity);
    if (!menuId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10 || seen.has(menuId)) {
      throw new HttpsError('invalid-argument', '메뉴와 수량을 다시 확인해 주세요.');
    }
    seen.add(menuId);
    const menu = findMenu(menuId);
    if (!menu || menu.available === false) throw new HttpsError('invalid-argument', '선택한 메뉴를 찾을 수 없습니다.');
    return { menuId: menu.id, name: menu.name, price: Number(menu.price), quantity, subtotal: Number(menu.price) * quantity };
  });
  const itemCount = items.reduce((total, item) => total + item.quantity, 0);
  const totalPrice = items.reduce((total, item) => total + item.subtotal, 0);
  if (itemCount > 30 || !Number.isSafeInteger(totalPrice) || totalPrice <= 0 || totalPrice > 500000) {
    throw new HttpsError('invalid-argument', '한 예약의 메뉴 수량 또는 결제 금액 한도를 넘었습니다.');
  }
  return { items, itemCount, totalPrice, menuName: items.map((item) => `${item.name} ×${item.quantity}`).join(', ') };
}

async function allocateNumber(counterName, prefix) {
  const ref = db.doc(`reservation/council/counters/${counterName}`);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const value = (snapshot.exists ? Number(snapshot.data().value) : 0) + 1;
    transaction.set(ref, { value }, { merge: true });
    return `${prefix}-${String(value).padStart(4, '0')}`;
  });
}

// Reserve both serials together. Never reuse an allocated range, even if an
// individual reservation subsequently fails its own transaction.
const pendingSerials = [];
let allocatingSerials = false;
function reservationNumbers() {
  return new Promise((resolve, reject) => {
    pendingSerials.push({resolve, reject});
    if (!allocatingSerials) {
      allocatingSerials = true;
      setTimeout(allocatePendingSerials, 12);
    }
  });
}

async function allocatePendingSerials() {
  const group = pendingSerials.splice(0, 50);
  try {
    const start = await db.runTransaction(async tx => {
      const docs = await tx.getAll(db.doc('reservation/council/counters/reservation'),
        db.doc('reservation/council/counters/reservationEvent'));
      return docs.map(doc => {
        const value = Number(doc.get('value') ?? 0);
        if (!Number.isSafeInteger(value + group.length) || value < 0) throw new HttpsError('failed-precondition','예약 번호 설정을 확인하세요.');
        tx.set(doc.ref, {value: value + group.length}, {merge: true});
        return value;
      });
    }, {maxAttempts: 9});
    group.forEach(({resolve}, i) => resolve(start.map((value, index) =>
      (index ? 'H-' : 'council-food-') + String(value + i + 1).padStart(4, '0'))));
  } catch (error) {
    group.forEach(({reject}) => reject(error));
  } finally {
    if (pendingSerials.length) setImmediate(allocatePendingSerials);
    else allocatingSerials = false;
  }
}

// Let each short burst finish its range reads and writes before returning
// tickets for checkout. Never share transactions or results between users.
const creationQueue = [];
let creating = false;
function createInOrder(work) {
  return new Promise((resolve,reject) => {
    creationQueue.push({work,resolve,reject});
    if (!creating) {
      creating = true;
      setImmediate(drainCreations);
    }
  });
}
async function drainCreations() {
  const done = [];
  while (creationQueue.length && done.length < 12) {
    const {work,resolve,reject} = creationQueue.shift();
    try {
      const result = await db.runTransaction(work);
      done.push(() => resolve(result));
    } catch (error) { reject(error); }
  }
  done.forEach(finish => finish());
  if (creationQueue.length) setImmediate(drainCreations);
  else creating = false;
}

// Keep only the current undo checkpoint with the reservation. Historical rows
// are derived from committed Firestore changes and retained exclusively in RTDB.
function addReservationEvent(transaction, ref, reservation, input) {
  const checkpoint = {
    currentAction: input.type, handledBy: input.actorUid || null, actionVersion: FieldValue.increment(1),
    undoState: input.undoable ? input.previousSnapshot : null
  };
  transaction.set(ref, checkpoint, {mergeFields:Object.keys(checkpoint)});
  return {id:input.eventNo};
}

async function historyRows(kind, reservationId, limit) {
  const isEvents = kind === 'events';
  let query = rtdb.ref(isEvents ? 'audit/reservations/history' : 'audit/operations/history');
  let legacy = db.collection(isEvents ? 'reservation/council/reservationEvents' : 'reservation/council/operationEvents');
  if (reservationId) {
    query = query.orderByChild('reservationId').equalTo(reservationId);
    legacy = legacy.where('reservationId','==',reservationId);
  } else {
    query = query.orderByChild('occurredAt');
    legacy = legacy.orderBy('occurredAt','desc');
  }
  if (limit) { query=query.limitToLast(limit); legacy=legacy.limit(limit); }
  const [live, previous] = await Promise.all([query.get(),legacy.get()]);
  const rows = new Map(previous.docs.map(d=>[d.id,{...d.data(),id:d.id,occurredAt:d.get('occurredAt')?.toMillis() || 0}]));
  live.forEach(item=>{rows.set(item.key,{...item.val(),id:item.key});});
  const sorted=[...rows.values()].sort((a,b)=>b.occurredAt-a.occurredAt);
  return limit ? sorted.slice(0,limit) : sorted;
}

function auditTimeKst(at) {
  return new Date(at + 9 * 60 * 60 * 1000).toISOString().replace(/Z$/, '+09:00');
}

async function logAdminRead(admin, collection) {
  const at=Date.now();
  await rtdb.ref('audit/operations/entries/'+at+'-'+rtdb.ref().push().key)
    .set({actorUid:admin.uid,actorName:admin.name || null,action:'audit_read',at,atKst:auditTimeKst(at),collection});
}

export const recentReservationHistory=checkedCall(async request=>{
  const admin=await getProfile(request,'field');
  const rows=await historyRows('events',null,50);
  await logAdminRead(admin,'reservation_history');
  const ids=[...new Set(rows.filter(r=>r.undoable).map(r=>r.reservationId))];
  const current=ids.length ? await db.getAll(...ids.map(id=>db.collection('reservation/council/tickets').doc(id))) : [];
  const undoIds=new Set(current.map(d=>d.get('lastEventId')));
  return {rows:rows.map(r=>({id:r.id,type:r.type,eventNo:r.eventNo,reservationId:r.reservationId,
    reservationNo:r.reservationNo,occurredAt:r.occurredAt,occurredAtKst:r.occurredAtKst || auditTimeKst(r.occurredAt),actorUid:r.actorUid || null,actorNameSnapshot:r.actorNameSnapshot || r.actorType || '',undoable:!!r.undoable && undoIds.has(r.id)}))};
});

function snapshotState(data) {
  return {
    currentStatus: data.currentStatus,
    queueOrder: data.queueOrder ?? null,
    teamsAhead: data.teamsAhead ?? null,
    holdCount: data.holdCount ?? 0,
    pickupAt: data.pickupAt || null,
    missedAt: data.missedAt || null,
    cookingStartedAt: data.cookingStartedAt || null,
    cookingCompletedAt: data.cookingCompletedAt || null,
    requiredCookUids: data.requiredCookUids || [],
    completedCookUids: data.completedCookUids || [],
    cancelMemo: data.cancelMemo || null
  };
}

async function normalizeQueue(transaction, mutation = null) {
  const snapshot = await transaction.get(db.collection('reservation/council/tickets').where('currentStatus', 'in', ACTIVE).orderBy('queueOrder'));
  let queue = snapshot.docs.map((item) => ({ ref: item.ref, id: item.id, ...item.data() })).filter((item) => item.currentStatus !== 'held');
  if (mutation?.removeId) queue = queue.filter((item) => item.id !== mutation.removeId);
  if (mutation?.moveToEndId) {
    const item = queue.find((entry) => entry.id === mutation.moveToEndId);
    queue = queue.filter((entry) => entry.id !== mutation.moveToEndId);
    if (item) queue.push({ ...item, queueOrder: mutation.queueOrder });
  }
  if (mutation?.restore && mutation.restore.currentStatus !== 'held') {
    queue = queue.filter((item) => item.id !== mutation.restore.id);
    queue.push(mutation.restore);
    queue.sort((a, b) => Number(a.queueOrder || 0) - Number(b.queueOrder || 0));
  }
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index];
    const currentStatus = index > 0 && item.currentStatus === 'called' ? 'waiting' : item.currentStatus;
    const updates = { currentStatus, teamsAhead: index, queueOrder: item.queueOrder };
    transaction.set(item.ref, updates, { merge: true });
  }
  return queue;
}

// Keep the list visible for at least the pickup window, including after a console edit.
function pickupPolicy(settings={}) {
  const seconds=(value,fallback,min,max)=>Number.isFinite(value)?Math.max(min,Math.min(max,Math.trunc(value))):fallback;
  const noShowGraceSeconds=seconds(settings.noShowGraceSeconds,60,10,600);
  const noShowListSeconds=Math.max(noShowGraceSeconds,seconds(settings.noShowListSeconds,180,30,3600));
  return {noShowGraceSeconds,noShowListSeconds};
}

export const getPublicSettings = checkedCall(async () => {
  const [settings, site, policy] = await Promise.all([ensureSettings(), db.doc("info/site").get(), db.doc('reservation/council/settings/onsiteQr').get()]);
  // 예약 첫 화면에 보여 줄 대기 팀 수(결제가 끝나 줄에 선 예약). 문서를 읽지 않고 개수만 센다.
  const waiting = await db.collection('reservation/council/tickets').where('currentStatus', 'in', IN_LINE).count().get();
  const now = Date.now();
  const { start, end, open } = reservationWindow(settings, now);
  const pauses = activePauses(settings.pauses, now);
  const publicPause = (pause) => pause ? { reason: pause.reason, label: pauseLabel(pause), until: pause.until === null ? null : new Date(pause.until).toISOString() } : null;
  const boothPause = pauses.all || null;
  return {
    boothId:'council-food',
    pause: publicPause(boothPause),
    waitingTeams: waiting.data().count,
    eventName: settings.eventName,
    serviceName: settings.serviceName,
    menus: availableMenuItems().map(({ id, name, price, description, emoji }) => ({ id, name, price, description, emoji, paused: publicPause(pauses[id]) })),
    acceptingReservations: settings.acceptingReservations === true,
    serverNow: now,
    onsiteOnly: policy.get("reservationEnabled") === false,
    acceptingNow: policy.get("reservationEnabled") !== false && site.get("paymentStops.council") !== true && site.get("festivalEnded") !== true && site.get("systemOpen") !== false && site.get("reservationsEnabled") !== false && site.get("paymentsEnabled") !== false && open && !boothPause,
    reservationStartAt: Number.isFinite(start) ? new Date(start).toISOString() : null,
    reservationEndAt: Number.isFinite(end) ? new Date(end).toISOString() : null,
    notice: settings.notice || '',
    description: settings.description || '',
    // 부스 전체 중지는 예전 쉬는 시간 칸으로도 알려 이전 화면에서도 안내가 보이게 한다.
    breakActive: Boolean(boothPause) || settings.breakActive === true,
    breakReason: boothPause ? pauseLabel(boothPause) : settings.breakReason || null,
    breakPlannedEndAt: boothPause ? publicPause(boothPause).until : settings.breakPlannedEndAt?.toDate?.().toISOString() || null,
    ...pickupPolicy(settings)
  };
});

export const issueCouncilOnsiteOrder = checkedCall({consumeAppCheckToken:true}, async request => {
  if (request.app?.alreadyConsumed) throw new HttpsError('permission-denied','요청을 다시 시작해 주세요.');
  await getProfile(request, 'field');
  const order = normalizeOrderItems(request.data?.items);
  return db.runTransaction(async tx => {
    const [settings, policy, config, merchant] = await tx.getAll(SETTINGS_REF, db.doc('reservation/council/settings/onsiteQr'), db.doc('info/site'), db.doc('users/reservation-system'));
    if (config.get('onsitePaymentsEnabled') === false) throw new HttpsError('failed-precondition','관리자가 전체 현장 결제를 중지했습니다.');
    const pauses = activePauses(settings.get('pauses'));
    if (policy.get('onsiteQrEnabled') !== true || settings.get('breakActive') === true || pauses.all ||
        order.items.some(item=>pauses[item.menuId]) || config.get('festivalEnded') === true || config.get('systemOpen') === false || config.get('paymentStops.council') === true || config.get('paymentsEnabled') === false ||
        order.totalPrice < (config.get('minPayment') || 1) || order.totalPrice > (config.get('maxPayment') || 1000000)) {
      throw new HttpsError('failed-precondition','현재 선택한 상품은 현장 QR 결제를 받을 수 없습니다.');
    }
    const issuerUid = request.auth.uid;
    const operationId = request.data.operationId == null ? null : parseOperationId(request.data.operationId);
    const orders = db.collection('bank/checkout/orders');
    const ref = operationId ? orders.doc(createHash('sha256').update(JSON.stringify(['food',issuerUid,operationId])).digest('hex')) : orders.doc();
    const fingerprint = createHash('sha256').update(JSON.stringify(order.items)).digest('hex');
    const query = new URLSearchParams({orderId:ref.id,shopId:merchant.id});
    const result = {orderId:ref.id,shopId:merchant.id,amount:order.totalPrice,paymentUrl:`https://bokseong.github.io/bank/payment.html?${query}`};
    const prior = operationId && (await tx.get(ref)).data();
    if (prior) {
      if (prior.fingerprint !== fingerprint || prior.status !== 'pending' || prior.expiresAt.toMillis() <= Date.now())
        throw new HttpsError('already-exists','기존 주문 상태를 확인한 뒤 새로 발급하세요.');
      return {...result,expiresAt:prior.expiresAt.toMillis()};
    }
    if (operationId) tx.create(db.doc('bank/checkout/onsiteStatus/'+ref.id),{issuerUid,status:'pending'});
    if (!merchant.exists) {
      tx.create(merchant.ref,{name:'복성고 학생회 먹거리 부스',studentId:'SYSTEM',role:'settlement',status:'active',balance:0,systemMerchant:true,
        createdAt:FieldValue.serverTimestamp()});
    }

    const seconds = config.get('qrExpirySeconds');
    const expiresAt = Date.now() + (Number.isInteger(seconds) && seconds >= 60 && seconds <= 300 ? seconds : 180) * 1000;
    tx.create(ref,{...(operationId && {issuerUid,fingerprint}),source:'councilOnsite',shopUid:merchant.id,shopName:'복성고 학생회 먹거리 부스',status:'pending',
      items:order.items,quantity:order.itemCount,amount:order.totalPrice,productName:order.menuName,
      createdAt:FieldValue.serverTimestamp(),expiresAt:Timestamp.fromMillis(expiresAt)});
    return {...result,expiresAt};
  });
});

export const createReservation = checkedCall(async (request) => {
  const user = await customerIdentity(request);
  const studentId = String(user.studentId || '');
  const studentName = String(user.name || '');
  if ((!studentId && !user.isTeacher && user.role !== 'teacher') || !studentName) throw new HttpsError('failed-precondition','은행 계정 정보를 확인하세요.');
  const token = String(request.data?.customerToken || '');
  const paymentMethod = request.data?.paymentMethod ?? 'points';
  // 현장(현금) 결제 예약은 받지 않는다. 현금은 복성페이 포인트 충전 때 내거나 부스에 직접 문의한다.
  if (paymentMethod !== 'points') throw new HttpsError('invalid-argument', '포인트 결제만 할 수 있어요. 현금 결제는 부스에 직접 문의해 주세요.');
  let order;
  // Accept the former single-menu payload during the static-site deployment window.
  try { order = normalizeOrderItems(request.data?.items ?? [{ menuId: request.data?.menuId, quantity: 1 }]); }
  catch (error) { throw error instanceof HttpsError ? error : new HttpsError('invalid-argument', '주문 메뉴를 확인해 주세요.'); }
  if (!/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '고객 token 형식이 올바르지 않습니다.');
  const operationId = parseOperationId(request.data?.operationId);
  const recoveryCode = recoveryCodeForToken(token);
  const [reservationNo, eventNo] = await reservationNumbers();
  const queueNo = paymentMethod === 'onsite' ? await allocateNumber('queue', 'Q') : null;
  const result = await createInOrder(async (transaction) => {
    const operationRef = db.doc(`reservation/council/operations/${operationId}`);
    const operationSnapshot = await transaction.get(operationRef);
    if (operationSnapshot.exists) {
      if (operationSnapshot.data().customerUid !== user.uid || operationSnapshot.data().customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '예약 요청 정보가 일치하지 않습니다.');
      return operationSnapshot.data().result;
    }
    await transaction.get(db.doc('reservation/council/bankAccess/'+user.uid));
    const latest = await customerIdentity(request, transaction);
    if (String(latest.studentId || '') !== studentId || latest.name !== studentName)
      throw new HttpsError('aborted','회원 정보가 변경되었습니다. 다시 예약해 주세요.');
    if (latest.withdrawalId) throw new HttpsError('failed-precondition','탈퇴 처리 중에는 예약할 수 없습니다.');
    const [settingsSnapshot, site, policy] = await transaction.getAll(SETTINGS_REF, db.doc('info/site'), db.doc('reservation/council/settings/onsiteQr'));
    if (policy.get('reservationEnabled') === false) throw new HttpsError('failed-precondition','현장 결제만 가능합니다.');
    if (site.get('festivalEnded') === true || site.get('systemOpen') === false || site.get('reservationsEnabled') === false || site.get('paymentStops.council') === true || site.get('paymentsEnabled') === false) throw new HttpsError('failed-precondition','운영이 중지되었습니다.');
    if (!settingsSnapshot.exists) throw new HttpsError('failed-precondition', '행사 설정이 아직 준비되지 않았습니다.');
    const settings = settingsSnapshot.data();
    const now = Date.now();
    if (!reservationWindow(settings, now).open) {
      throw new HttpsError('failed-precondition', '현재는 새 예약을 받고 있지 않습니다.');
    }
    const pauses = activePauses(settings.pauses, now);
    if (pauses.all) throw new HttpsError('failed-precondition', `지금은 예약을 잠시 받지 않아요 (${pauseLabel(pauses.all)}).`);
    const pausedItem = order.items.find((item) => pauses[item.menuId]);
    if (pausedItem) throw new HttpsError('failed-precondition', `${pausedItem.name}은(는) 지금 주문할 수 없어요 (${pauseLabel(pauses[pausedItem.menuId])}).`);
    const tickets = db.collection('reservation/council/tickets');
    const sameStudent = await transaction.get((studentId ? tickets.where('studentIdNormalized', '==', studentId) : tickets.where('customerUid', '==', user.uid)).select('currentStatus','createdAt'));
    const unpaid = sameStudent.docs.filter(item => item.get('currentStatus') === 'payment_pending');
    const checkouts = unpaid.length ? await transaction.getAll(...unpaid.map(item => db.doc(`bank/checkout/reservationCheckouts/${item.id}`))) : [];
    const pending = unpaid.filter((item,index) => {
      const checkout = checkouts[index].data();
      return checkout
        ? checkout.status === 'pending' && eventTimeMillis(checkout.expiresAt, 0) > now
        : now - eventTimeMillis(item.get('createdAt'), 0) < 5 * 60 * 1000;
    });
    if (pending.length >= 3) throw new HttpsError('resource-exhausted', '미결제 예약은 최대 3건까지 만들 수 있습니다. 기존 예약을 결제하거나 기한이 지날 때까지 기다려 주세요.');
    const recent = sameStudent.docs.some((item) => now - (item.data().createdAt?.toMillis?.() || 0) < 15 * 1000);
    if (recent) throw new HttpsError('resource-exhausted', '연속 예약은 15초 뒤에 다시 시도해 주세요.');
    const active = paymentMethod === 'onsite' ? await transaction.get(db.collection('reservation/council/tickets').where('currentStatus', 'in', ACTIVE).orderBy('queueOrder')) : null;
    const ref = db.collection('reservation/council/tickets').doc(reservationNo);
    const reservation = {
      boothId:'council-food', reservationNo, reservationId:ref.id, studentIdNormalized: studentId, studentName,
      // Keep the legacy fields for existing views/exports; menuPrice is now the order total.
      menuId: order.items[0].menuId, menuName: order.menuName, menuPrice: order.totalPrice,
      items: order.items, itemCount: order.itemCount,
      createdAt: FieldValue.serverTimestamp(), queueIndexAtCreation: active?.size ?? null,
      estimatedWaitMinutes: null, test: false,
      currentStatus: active ? 'waiting' : 'payment_pending', queueOrder: queueNo ? Number(queueNo.split('-')[1]) : null, teamsAhead: active?.size ?? null,
      holdCount: 0, customerUid: user.uid, customerTokenHash: hashToken(token), recoveryCodeHash: hashToken(recoveryCode),
      pickupAt: null, missedAt: null, cancelMemo: null, lastEventId: null,
      requiredCookUids: [], completedCookUids: [], paymentMethod, paymentStatus: paymentMethod === 'onsite' ? 'onsite_unpaid' : 'pending', paymentCheckoutId: null, paymentTransactionId: null,
      cookingStartedAt: null
    };
    // The serial is also the document ID. Never overwrite a ticket after a counter reset.
    Object.assign(reservation,{lastEventId:eventNo,currentAction:'apply',handledBy:user.uid,actionVersion:1,undoState:null});
    transaction.create(ref, reservation);
    const publicData = { ...publicReservation(ref.id, { ...reservation, createdAt: Timestamp.now() }) };
    const operationResult = { created: true, reservation: publicData };
    transaction.set(operationRef, { result: operationResult, customerUid: user.uid, customerTokenHash: hashToken(token), createdAt: FieldValue.serverTimestamp() });
    return operationResult;
  });
  return { ...result, recoveryCode };
});

export const startReservationPayment = checkedCall({ serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret] }, async (request) => {
  const user = await customerIdentity(request);
  const reservationId = String(request.data?.reservationId || '').trim();
  const token = String(request.data?.customerToken || '');
  if (!reservationId || !/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '예약 결제 정보가 올바르지 않습니다.');
  const reservationRef = db.doc(`reservation/council/tickets/${reservationId}`);
  const paymentSessionRef = db.doc(`reservation/council/paymentSessions/${reservationId}`);
  const snapshot = await reservationRef.get();
  if (!snapshot.exists) throw new HttpsError('not-found', '예약을 찾을 수 없습니다.');
  const reservation = snapshot.data();
  if (reservation.paymentMethod === 'onsite') throw new HttpsError('failed-precondition', '현장 결제 예약입니다.');
  if (!ownedBy(reservation, user) || reservation.customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '최초 예약 기기에서만 결제를 시작할 수 있습니다.');
  if (reservation.currentStatus !== 'payment_pending') throw new HttpsError('failed-precondition', '결제를 시작할 수 있는 예약 상태가 아닙니다.');
  const [settings, site] = await Promise.all([ensureSettings(), db.doc('info/site').get()]);
  if (site.get('festivalEnded') === true || site.get('systemOpen') === false || site.get('reservationsEnabled') === false || site.get('paymentStops.council') === true || site.get('paymentsEnabled') === false) throw new HttpsError('failed-precondition','운영이 중지되었습니다.');
  const now = Date.now();
  if (!reservationWindow(settings, now).open) throw new HttpsError('failed-precondition', '현재는 결제를 시작할 수 없습니다.');
  const pauses = activePauses(settings.pauses, now);
  if (pauses.all || (reservation.items || [reservation]).some(item => pauses[item.menuId])) {
    throw new HttpsError('failed-precondition', '접수 중지된 메뉴는 결제할 수 없습니다.');
  }
  const payload = JSON.stringify({ reservationId, reservationNo: reservation.reservationNo, amount: Number(reservation.menuPrice), menuName: String(reservation.menuName || '').slice(0, 80) });
  const timestamp = String(Date.now());
  let response;
  try {
    response = await fetch(BANK_CHECKOUT_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-reservation-timestamp': timestamp, 'x-reservation-signature': signPaymentPayload(timestamp, payload) }, body: payload });
  } catch { throw new HttpsError('unavailable', '결제 서비스를 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.checkoutId || !data.paymentUrl) throw new HttpsError('failed-precondition', data.error || '결제 요청을 준비하지 못했습니다.');
  const paymentUrl = requireBankPaymentUrl(data.paymentUrl);
  return db.runTransaction(async (transaction) => {
    const currentReservation = await transaction.get(reservationRef);
    if (!currentReservation.exists || currentReservation.data().customerTokenHash !== hashToken(token) || currentReservation.data().currentStatus !== 'payment_pending') throw new HttpsError('failed-precondition', '결제를 시작할 수 있는 예약 상태가 아닙니다.');
    transaction.set(reservationRef, { paymentStatus: 'checkout_created', paymentCheckoutId: data.checkoutId, paymentStartedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    transaction.set(paymentSessionRef, { paymentUrl, checkoutId: data.checkoutId, refreshedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { paymentUrl };
  });
});

export const confirmBankPayment = onRequest({ ...httpOptions, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret], cors: false }, async (request, response) => {
  try {
    const input = verifyBankCallback(request);
    const reservationId = String(input.reservationId || '').trim(), checkoutId = String(input.checkoutId || '').trim(), transactionId = String(input.bankTransactionId || '').trim();
    const amount = Number(input.amount);
    if (!/^[A-Za-z0-9_-]{8,160}$/.test(reservationId) || !/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId) || !/^[A-Za-z0-9_-]{8,160}$/.test(transactionId) || !Number.isSafeInteger(amount) || amount <= 0) throw new HttpsError('invalid-argument', '결제 확인 정보가 올바르지 않습니다.');
    const eventNo = await allocateNumber('reservationEvent', 'H');
    await db.runTransaction(async (transaction) => {
      const ref = db.doc(`reservation/council/tickets/${reservationId}`), snapshot = await transaction.get(ref);
      const archived = (await rtdb.ref(`archivedPayments/${transactionId}`).get()).val();
      if (archived === reservationId) return false;
      if (archived) throw new HttpsError('already-exists', '이미 처리된 결제 거래입니다.');
      if (!snapshot.exists) throw new HttpsError('not-found', '예약을 찾을 수 없습니다.');
      const reservation = snapshot.data();
      if (checkoutId !== reservationId || (reservation.reservationId &&
          (reservation.reservationId !== reservationId || reservation.reservationNo !== reservationId ||
           input.reservationNo !== reservationId || !/^council-(?:food-)?\d{4,}$/.test(reservationId))) ||
          (input.reservationNo != null && input.reservationNo !== reservation.reservationNo))
        throw new HttpsError('failed-precondition','예약 번호가 결제 정보와 일치하지 않습니다.');
      if (reservation.paymentTransactionId === transactionId) return false;
      const existingTransaction = await transaction.get(db.collection('reservation/council/tickets').where('paymentTransactionId', '==', transactionId).limit(1));
      if (!existingTransaction.empty) throw new HttpsError('already-exists', '이미 처리된 결제 거래입니다.');
      if (reservation.currentStatus !== 'payment_pending' || reservation.paymentCheckoutId !== checkoutId || Number(reservation.menuPrice) !== amount) throw new HttpsError('failed-precondition', '예약 결제 상태가 일치하지 않습니다.');
      const active = await transaction.get(db.collection('reservation/council/tickets').where('currentStatus', 'in', IN_LINE).orderBy('queueOrder'));
      const counterRef = db.doc('reservation/council/counters/queue');
      const counter = await transaction.get(counterRef);
      const queueOrder = (counter.get('value') || 0) + 1;
      transaction.set(counterRef,{value:queueOrder},{merge:true});
      const currentStatus = 'waiting';
      const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type: 'payment_confirmed', actorType: 'system', actorUid: null, actorName: '복성페이', operationId: `bank-${transactionId}`, undoable: false });
      transaction.update(ref, { currentStatus, queueOrder, teamsAhead: active.size, queueIndexAtCreation: active.size, requiredCookUids: [], completedCookUids: [], cookingStartedAt: null, paymentStatus: 'paid', paymentTransactionId: transactionId, paidAt: FieldValue.serverTimestamp(), lastEventId: added.id, updatedAt: FieldValue.serverTimestamp() });
      return true;
    });
    response.status(200).json({ ok: true });
  } catch (error) {
    response.status(error instanceof HttpsError && error.code === 'permission-denied' ? 403 : 400).json({ error: error.message || '결제 확인을 처리하지 못했습니다.' });
  }
});

export const authorizeBankRefund = onRequest({ ...httpOptions, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret], cors: false }, async (request, response) => {
  try {
    const { purpose, reservationId, originalPaymentId, amount } = verifyBankCallback(request);
    if (purpose !== 'refund' || !/^[\w-]{8,160}$/.test(reservationId) || !/^[\w-]{8,160}$/.test(originalPaymentId)) {
      throw new HttpsError('invalid-argument', '잘못된 환불 요청입니다.');
    }
    const ref = db.collection('reservation/council/tickets').doc(reservationId);
    let decision = await db.runTransaction(async tx => {
      const reservation = (await tx.get(ref)).data();
      if (!reservation) return 'missing';
      if (reservation.paymentTransactionId !== originalPaymentId ||
          reservation.menuPrice !== amount) throw new HttpsError('failed-precondition', '원결제 확인 대기 중입니다.');
      if (reservation.bankRefundId === originalPaymentId) return 'approved';
      if (reservation.paymentStatus !== 'paid' || !QUEUED.includes(reservation.currentStatus) ||
          reservation.everCooked || reservation.cookingStartedAt || reservation.cookingCompletedAt) return 'declined';
      // Undo can restore an old snapshot with an empty cookingStartedAt.
      const history = await tx.get(db.collection('reservation/council/reservationEvents').where('reservationId', '==', reservationId));
      if (history.docs.some(doc => {
        const e = doc.data();
        return ['cooking_start', 'cooking_complete'].includes(e.type) || e.previousSnapshot?.cookingStartedAt;
      })) return 'declined';
      await normalizeQueue(tx, { removeId: reservationId });
      tx.update(ref, { currentStatus: 'cancelled', paymentStatus: 'refund_authorized', bankRefundId: originalPaymentId,
        teamsAhead: null, cancelMemo: '복성페이 포인트 환불', lastEventId: null, updatedAt: FieldValue.serverTimestamp() });
      return 'approved';
    });
    if (decision === 'missing') {
      // Completed pickups can already have been moved out of Firestore.
      const archived = await rtdb.ref(`archivedPayments/${originalPaymentId}`).get();
      if (archived.val() !== reservationId) throw new HttpsError('failed-precondition', '원결제 확인 대기 중입니다.');
      decision = 'declined';
    }
    response.json({ decision, originalPaymentId });
  } catch (error) {
    response.status(error.code === 'permission-denied' ? 403 : 409).json({ error: '예약 환불 확인 실패' });
  }
});

async function customerReservationView(snapshot) {
  const data = snapshot.data();
  const view = publicReservation(snapshot.id, data);
  if (data.currentStatus === 'no_show') {
    const {noShowGraceSeconds}=pickupPolicy((await SETTINGS_REF.get()).data());
    const missed=data.missedAt?.toMillis?.() || 0;
    return {...view,noShowRemainingMs:Math.max(0,missed+noShowGraceSeconds*1000-Date.now())};
  }
  if (data.currentStatus !== 'payment_pending') return view;
  const checkout = await db.doc(`bank/checkout/reservationCheckouts/${snapshot.id}`).get();
  const info = checkout.data();
  // Bank commit can precede the reservation callback. Do not offer a second payment.
  if (info?.status === 'paid') return {...view,paidWithPoints:true,confirmingPayment:true};
  if (info && info.status !== 'pending') return {...view,currentStatus:'expired'};
  const expiresAt = info?.expiresAt?.toMillis?.() ?? (data.createdAt?.toMillis?.() || 0) + 300000;
  if (expiresAt && expiresAt <= Date.now()) return {...view,currentStatus:'expired'};
  return {...view,paymentRemainingMs:expiresAt-Date.now()};
}

export const lookupReservation = checkedCall(async (request) => {
  const user = await customerIdentity(request);
  let studentId;
  let studentName;
  let recoveryCode;
  try {
    studentId = user.studentId ? String(request.data?.studentId || '').trim() : '';
    if (user.studentId && !/^\d{4}$/.test(studentId)) throw new Error('학번은 숫자 4자리로 입력해 주세요.');
    studentName = String(request.data?.studentName || '').trim();
    if (!studentName || studentName.length > 20) throw new Error('이름은 1~20자로 입력해 주세요.');
    recoveryCode = normalizeReservationAccessCode(request.data?.recoveryCode);
  }
  catch (error) { throw new HttpsError('invalid-argument', error.message); }
  const tickets = db.collection('reservation/council/tickets');
  const snapshot = await (studentId ? tickets.where('studentIdNormalized', '==', studentId) : tickets.where('customerUid', '==', user.uid)).get();
  const recoveryCodeHash = hashToken(recoveryCode);
  const documents = snapshot.docs
    .filter((item) => {
      const row = item.data();
      return ownedBy(row, user) && row.studentName === studentName && row.recoveryCodeHash === recoveryCodeHash;
    })
    .sort((left, right) => (right.get('createdAt')?.toMillis?.() || 0) - (left.get('createdAt')?.toMillis?.() || 0));
  if (!documents.length) throw new HttpsError('not-found', '학번과 이름이 일치하는 예약이 없습니다.');
  const reservations = await Promise.all(documents.map(customerReservationView));
  return { reservation: reservations[0], reservations, recoveredViewOnly: true };
});

export const getCustomerReservation = checkedCall(async (request) => {
  const user = await customerIdentity(request);
  const reservationId = String(request.data?.reservationId || '');
  const token = String(request.data?.customerToken || '');
  if (!reservationId || !/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '예약 token이 올바르지 않습니다.');
  const snapshot = await db.doc(`reservation/council/tickets/${reservationId}`).get();
  if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
  const reservation = snapshot.data();
  if (!ownedBy(reservation, user) || reservation.customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '예약 token이 일치하지 않습니다.');
  return { reservation: { ...await customerReservationView(snapshot),
    paymentTransactionId: snapshot.get('paymentTransactionId') || null } };
});

export const cancelOwnReservation = checkedCall(async (request) => {
  const user = await customerIdentity(request);
  const id = String(request.data?.reservationId || '');
  const token = String(request.data?.customerToken || '');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  await db.runTransaction(async (transaction) => {
    const ref = db.doc(`reservation/council/tickets/${id}`);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
    const reservation = snapshot.data();
    if (!ownedBy(reservation, user) || reservation.customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '최초 예약 기기에서만 취소할 수 있습니다.');
    const checkout = await transaction.get(db.doc(`bank/checkout/reservationCheckouts/${id}`));
    if (checkout.get('status') === 'paid' || reservation.paymentStatus === 'paid') throw new HttpsError('failed-precondition', '결제 완료 예약은 환불 확인이 필요해 온라인에서 취소할 수 없습니다.');
    if (!QUEUED.includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '조리가 시작되기 전 예약만 취소할 수 있습니다.');
    const previousSnapshot = snapshotState(reservation);
    await normalizeQueue(transaction, { removeId: id });
    const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type: 'cancel', actorType: 'customer', actorUid: request.auth.uid, actorName: '본인', operationId, previousSnapshot, undoable: false });
    transaction.update(ref, { currentStatus: 'cancelled', teamsAhead: null, cancelMemo: '본인 취소', lastEventId: added.id, updatedAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

export const getStaffSession = checkedCall(async (request) => {
  const profile = await getProfile(request, 'field', true);
  await ensureSettings();
  return { profile: { uid: profile.uid, name: profile.name, role: profile.role, active: profile.active, absoluteAdmin: profile.absoluteAdmin === true } };
});

// Used by future customer login screens as well as allowing a newly logged-in
// person to be recorded before any privilege check.  This intentionally never
// returns other members' data or grants staff access.
export const getMemberSession = checkedCall(async (request) => {
  const bank = await bankIdentity(request);
  const canReserve = ['admin','admin1','support','council','booth_rep','student','member','teacher'].includes(bank.role) &&
    !(bank.boothSession && bank.boothSession.authTime === request.auth.token.auth_time);
  return { profile: { uid: bank.uid, name:bank.name, studentId:bank.studentId || '', active:true, canReserve,
    role:['admin','admin1'].includes(bank.role) ? 'admin' : 'member' } };
});

export const staffAction = checkedCall(async (request) => {
  const profile = await getProfile(request, 'field');
  const reservationId = String(request.data?.reservationId || '');
  const action = String(request.data?.action || '');
  if (!['pickup', 'no_show', 'hold', 'cancel'].includes(action)) throw new HttpsError('invalid-argument', '지원하지 않는 처리입니다.');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  await db.runTransaction(async (transaction) => {
    const latest = await bankIdentity(request,transaction);
    if (!['admin','admin1','support','council'].includes(latest.role)) {
      throw new HttpsError('permission-denied','예약 처리 권한이 없습니다.');
    }
    const operationRef = db.doc(`reservation/council/operations/${operationId}`);
    if ((await transaction.get(operationRef)).exists) return;
    const ref = db.doc(`reservation/council/tickets/${reservationId}`);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
    const reservation = snapshot.data();
    const settings = (await transaction.get(SETTINGS_REF)).data();
    // A refund already accepted by the bank must be decided before a handover.
    // Reading the job in this transaction serializes pickup vs. the buyer's request.
    let pickupSale;
    if (reservation.paymentTransactionId && reservation.paymentStatus === 'paid') {
      const paymentId = reservation.paymentTransactionId;
      const refund = await transaction.get(db.collection('bank/ledger/cancellationRequests').doc(paymentId));
      if (refund.get('status')==='awaiting_consent' && ['pickup','no_show'].includes(action)) {
        throw new HttpsError('failed-precondition','환불 요청을 먼저 승인하거나 거절하세요.');
      }
      if (['processing', 'approved'].includes(refund.get('status'))) {
        throw new HttpsError('failed-precondition', '환불 중이거나 환불된 예약은 처리할 수 없습니다.');
      }
      if (action === 'pickup' || action === 'no_show') {
        const sale = await transaction.get(db.collection('bank/ledger/transactions').doc(paymentId));
        if (sale.get('type') === 'reservation_payment' && sale.get('reservationId') === reservationId) pickupSale = sale.ref;
      }
    }
    if (action === 'cancel' && reservation.paymentStatus === 'paid') throw new HttpsError('failed-precondition', '결제 완료 예약은 환불 확인이 필요해 온라인에서 취소할 수 없습니다.');
    const previousSnapshot = snapshotState(reservation);
    const nextStatus = action === 'pickup' ? 'picked_up' : action === 'no_show' ? 'no_show' : action === 'cancel' ? 'cancelled' : 'held';
    let lateSeconds = null;
    if (reservation.currentStatus === 'no_show' && action === 'pickup') {
      const elapsed=Date.now()-(reservation.missedAt?.toMillis?.() || 0);
      lateSeconds = Math.floor(elapsed / 1000);
      if (elapsed < 0 || elapsed >= pickupPolicy(settings).noShowGraceSeconds*1000) throw new HttpsError('failed-precondition', '미수령 후 수령 가능 시간이 지났습니다.');
    } else if (!ACTIVE.includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '현재 상태에서는 처리할 수 없습니다.');
    // 줄에 선 팀은 앞 PROCESS_WINDOW팀 안에서만 순서 없이 처리한다. 보류 목록의 팀은 언제든 처리한다.
    if (['pickup', 'no_show', 'hold'].includes(action) && IN_LINE.includes(reservation.currentStatus)) {
      const front = await transaction.get(db.collection('reservation/council/tickets').where('currentStatus', 'in', IN_LINE).orderBy('queueOrder').limit(PROCESS_WINDOW));
      if (!front.docs.some((item) => item.id === reservationId)) throw new HttpsError('failed-precondition', `앞 ${PROCESS_WINDOW}팀 안에 든 예약만 처리할 수 있습니다.`);
    }
    if (action === 'hold' && !IN_LINE.includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '대기 중인 예약만 보류할 수 있습니다.');
    const type = action === 'pickup' ? 'pickup' : action;
    const updates = { currentStatus: nextStatus, updatedAt: FieldValue.serverTimestamp() };
    updates.teamsAhead = null;
    if (action === 'pickup') updates.pickupAt = FieldValue.serverTimestamp();
    if (action === 'no_show') updates.missedAt = FieldValue.serverTimestamp();
    if (action === 'cancel') updates.cancelMemo = '직원 취소';
    if (action === 'hold') updates.holdCount = FieldValue.increment(1);
    // 보류·수령·미수령·취소 모두 줄에서 빠지므로 남은 팀의 '앞 N팀'을 다시 매긴다.
    if (ACTIVE.includes(reservation.currentStatus)) await normalizeQueue(transaction, { removeId: reservationId });
    const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type, actorType: 'staff', actorUid: profile.uid, actorName: profile.name, operationId, previousSnapshot, lateSeconds, memo: action === 'cancel' ? '직원 취소' : null, undoable: action !== 'pickup' });
    if (pickupSale) transaction.update(pickupSale, { reservationStatus: nextStatus,
      pickupAt:action==='pickup'?FieldValue.serverTimestamp():FieldValue.delete() });
    if (action === 'pickup') transaction.create(db.doc(`reservation/council/pickupArchives/${reservationId}`), { operationId, customerUid: reservation.customerUid || null });
    updates.lastEventId = added.id;
    transaction.update(ref, updates);
    transaction.set(operationRef, { reservationId, result: { ok: true }, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

// A durable job is committed with pickup. A failed RTDB write leaves the
// source intact. A repeated delivery resumes cleanup using the same receipt.
export const archivePickup = onDocumentCreated({
  ...runtime,
  document: 'reservation/council/pickupArchives/{id}', retry: true
}, async (event) => {
  const id = event.params.id;
  const ref = db.doc(`reservation/council/tickets/${id}`);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const data = snapshot.data();
  if (data.currentStatus !== 'picked_up') throw new Error('Unexpected pickup state');
  const history = await db.collection('reservation/council/reservationEvents').where('reservationId', '==', id).get();
  const events = await historyRows('events', id);
  if (data.actionVersion && events.filter(row => row.actionVersion).length < data.actionVersion) {
    throw new Error('Waiting for committed reservation history');
  }
  const archive = rtdb.ref(`audit/reservations/pickups/${id}`);
  const receipt = {
    ...publicReservation(id, data), paymentMethod: data.paymentMethod || 'points',
    paymentStatus: data.paymentStatus, pickupAt: data.pickupAt.toMillis(), pickupAtKst: auditTimeKst(data.pickupAt.toMillis()),
    userUid: data.customerUid || null, userName: data.studentName || null,
    paymentTransactionId: data.paymentTransactionId || null,
    events
  };
  // Preserve the first complete snapshot even after a partially completed cleanup.
  await archive.transaction(previous => previous || JSON.parse(JSON.stringify(receipt)));
  if (data.paymentTransactionId) await rtdb.ref(`archivedPayments/${data.paymentTransactionId}`).set(id);
  const [tokens, creates, actions] = await Promise.all([
    ref.collection('notificationTokens').get(),
    db.collection('reservation/council/operations').where('result.reservation.id', '==', id).get(),
    db.collection('reservation/council/operations').where('reservationId', '==', id).get()
  ]);
  const writer = db.bulkWriter();
  const refs = [...tokens.docs, ...creates.docs, ...actions.docs].map(doc => doc.ref);
  // Older staff action receipts predate the reservationId field.
  for (const doc of history.docs) {
    const entry = doc.data();
    if (entry.actorType === 'staff' && ['cooking_start','cooking_complete','hold','pickup','no_show','cancel'].includes(entry.type) && /^[0-9a-f-]{20,64}$/i.test(entry.operationId)) {
      refs.push(db.doc(`reservation/council/operations/${entry.operationId}`));
    }
  }
  const deletes = Promise.all([...new Set(refs.map(item => item.path))].map(path => writer.delete(db.doc(path))));
  await Promise.all([deletes, writer.close()]);
  const eventsWriter = db.bulkWriter();
  const eventDeletes = Promise.all(history.docs.map(doc => eventsWriter.delete(doc.ref)));
  await Promise.all([eventDeletes, eventsWriter.close()]);
  const batch = db.batch();
  batch.delete(db.doc(`reservation/council/paymentSessions/${id}`));
  batch.delete(ref);
  batch.delete(event.data.ref);
  await batch.commit();
});

export const undoReservationEvent = checkedCall(async (request) => {
  const profile = await getProfile(request, 'field');
  const eventId = String(request.data?.eventId || '');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  await db.runTransaction(async (transaction) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(eventId)) throw new HttpsError('invalid-argument','올바른 기록을 선택하세요.');
    const latest = await transaction.get(db.collection('reservation/council/tickets').where('lastEventId','==',eventId).limit(1));
    if (latest.empty) throw new HttpsError('failed-precondition','가장 최근 상태 변경만 되돌릴 수 있습니다.');
    const reservationRef=latest.docs[0].ref, reservation=latest.docs[0].data();
    const event = reservation.currentAction ? {undoable:!!reservation.undoState,previousSnapshot:reservation.undoState}
      : (await transaction.get(db.collection('reservation/council/reservationEvents').doc(eventId))).data();
    if (!event) throw new HttpsError('not-found','기록이 없습니다.');
    if (reservation.lastEventId !== eventId || event.undoable !== true || !event.previousSnapshot) throw new HttpsError('failed-precondition', '가장 최근 상태 변경 기록만 되돌릴 수 있습니다.');
    let missedSale;
    if (reservation.currentStatus==='no_show' && reservation.paymentStatus==='paid' && reservation.paymentTransactionId) {
      const sale=await transaction.get(db.collection('bank/ledger/transactions').doc(reservation.paymentTransactionId));
      if (sale.get('type')==='reservation_payment' && sale.get('reservationId')===reservationRef.id &&
          sale.get('reservationStatus')==='no_show') missedSale=sale.ref;
    }
    if (ACTIVE.includes(event.previousSnapshot.currentStatus)) await normalizeQueue(transaction, { restore: { id: reservationRef.id, ref: reservationRef, ...event.previousSnapshot } });
    else if (ACTIVE.includes(reservation.currentStatus)) await normalizeQueue(transaction, { removeId: reservationRef.id });
    const added = await addReservationEvent(transaction, reservationRef, reservation, { eventNo, type: 'undo', actorType: 'staff', actorUid: profile.uid, actorName: profile.name, operationId, targetEventId: eventId, undoable: false });
    const restored = { ...event.previousSnapshot, lastEventId: added.id, updatedAt: FieldValue.serverTimestamp() };
    if (missedSale) transaction.update(missedSale,{reservationStatus:FieldValue.delete()});
    transaction.update(reservationRef, restored);
  });
  return { ok: true };
});

export const updateSettings = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const data = request.data || {};
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?[+-]\d{2}:\d{2}$/.test(String(data.reservationStartAt || '')) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?[+-]\d{2}:\d{2}$/.test(String(data.reservationEndAt || ''))) throw new HttpsError('invalid-argument', '접수 시각에는 시간대 정보가 필요합니다.');
  const start = new Date(data.reservationStartAt);
  const end = new Date(data.reservationEndAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) throw new HttpsError('invalid-argument', '접수 시작·마감 시각을 확인해 주세요.');
  let serviceName;
  let eventName;
  try { serviceName = normalizeName(data.serviceName); eventName = String(data.eventName || '').trim(); } catch (error) { throw new HttpsError('invalid-argument', error.message); }
  if (eventName.length < 2 || eventName.length > 50) throw new HttpsError('invalid-argument', '행사 이름은 2–50자로 입력해 주세요.');
  const updates = {
    eventName, serviceName,
    reservationStartAt: Timestamp.fromDate(start), reservationEndAt: Timestamp.fromDate(end),
    ...pickupPolicy(data),
    updatedAt: FieldValue.serverTimestamp()
  };
  // 공지와 예약 접수 여부는 운영실 설정 탭(manageBooth)에서 바꾼다. 예전 화면이 보낸 값만 그대로 반영한다.
  if (typeof data.notice === 'string') updates.notice = data.notice.trim().slice(0, 100);
  if (typeof data.acceptingReservations === 'boolean') updates.acceptingReservations = data.acceptingReservations;
  parseOperationId(data.operationId);
  await SETTINGS_REF.set({ ...updates, operationKind: 'settings', updatedBy: profile.uid }, { merge: true });
  return { ok: true };
});

// 운영실 설정 탭: 공지, 접수 중지(부스 전체 또는 메뉴별, 시간 지정 또는 영구)
export const manageBooth = checkedCall(async (request) => {
  const profile = await getProfile(request, 'field');
  const data = request.data || {};
  parseOperationId(data.operationId);
  const action = String(data.action || '');
  const stamp = { updatedBy: profile.uid, updatedAt: FieldValue.serverTimestamp() };
  if (action === 'notice') {
    await SETTINGS_REF.set({ notice: String(data.notice || '').trim().slice(0, 100), operationKind: 'notice', ...stamp }, { merge: true });
    return { ok: true };
  }
  // 부스 지도에 보이는 소개. 예약·결제에는 쓰지 않는다.
  if (action === 'description') {
    if (typeof data.description !== 'string' || data.description.trim().length > 500) throw new HttpsError('invalid-argument', '소개는 500자까지 쓸 수 있어요.');
    await SETTINGS_REF.set({ description: data.description.trim(), operationKind: 'description', ...stamp }, { merge: true });
    return { ok: true };
  }
  const validTarget = (target) => target === 'all' || MENU_ITEMS.some((menu) => menu.id === target);
  await ensureSettings();
  await db.runTransaction(async (transaction) => {
    const current = (await transaction.get(SETTINGS_REF)).data() || {};
    const nowMs = Date.now();
    let reopen = false;
    // 이미 끝난 중지는 정리하고, 남은 것만 다시 저장한다.
    const pauses = Object.fromEntries(Object.entries(activePauses(current.pauses, nowMs)).map(([target, pause]) => [target, {
      reason: pause.reason, note: pause.note, until: pause.until === null ? null : Timestamp.fromMillis(pause.until),
      startedAt: current.pauses?.[target]?.startedAt || Timestamp.fromMillis(nowMs)
    }]));
    if (action === 'pause') {
      const targets = [...new Set((Array.isArray(data.targets) ? data.targets : []).map(String))];
      if (!targets.length || targets.length > MENU_ITEMS.length + 1 || !targets.every(validTarget)) throw new HttpsError('invalid-argument', '중지할 대상을 골라 주세요.');
      const reason = String(data.reason || '');
      if (!PAUSE_REASONS[reason]) throw new HttpsError('invalid-argument', '중지 사유를 골라 주세요.');
      const note = reason === 'other' ? String(data.note || '').trim().slice(0, 30) : '';
      if (reason === 'other' && !note) throw new HttpsError('invalid-argument', '기타 사유를 입력해 주세요.');
      const minutes = data.minutes === null || data.minutes === undefined ? null : Number(data.minutes);
      if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 600)) throw new HttpsError('invalid-argument', '중지 시간은 1–600분으로 정해 주세요.');
      for (const target of targets) {
        pauses[target] = { reason, note, startedAt: Timestamp.fromMillis(nowMs), until: minutes === null ? null : Timestamp.fromMillis(nowMs + minutes * 60000) };
      }
    } else if (action === 'resume' || action === 'extend') {
      const target = String(data.target || '');
      // 예전 '새 예약 받기'가 꺼져 있던 경우도 부스 전체 다시 열기로 켠다.
      const legacyClosed = target === 'all' && current.acceptingReservations !== true;
      if (!validTarget(target) || (!pauses[target] && !(action === 'resume' && legacyClosed))) throw new HttpsError('failed-precondition', '이미 다시 열렸거나 중지 중이 아닙니다.');
      if (action === 'resume') { delete pauses[target]; if (target === 'all') reopen = true; }
      else {
        const minutes = Number(data.minutes ?? 5);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new HttpsError('invalid-argument', '연장 시간을 확인해 주세요.');
        if (pauses[target].until === null) throw new HttpsError('failed-precondition', '영구 중지는 연장할 수 없습니다.');
        pauses[target].until = Timestamp.fromMillis(Math.max(nowMs, pauses[target].until.toMillis()) + minutes * 60000);
      }
    } else throw new HttpsError('invalid-argument', '지원하지 않는 작업입니다.');
    transaction.update(SETTINGS_REF, { pauses, ...(reopen ? { acceptingReservations: true } : {}), operationKind: 'pause_' + action, ...stamp });
  });
  return { ok: true };
});

export const exportCsv = checkedCall({ timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
  const admin = await getProfile(request, 'admin');
  await logAdminRead(admin,'reservation_export');
  const type = String(request.data?.type || '');
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  if (type === 'all') {
    const [reservations, events, operations, rtdbLogs, pickups] = await Promise.all([
      db.collection('reservation/council/tickets').get(), historyRows('events'), historyRows('operations'), rtdb.ref('logs').once('value'), rtdb.ref('audit/reservations/pickups').get()
    ]);
    const rows = [
      ...reservations.docs.map((item) => ['Firestore', item.ref.path, JSON.stringify(item.data())]),
      ...events.map(item=>['예약 이력',item.id,JSON.stringify(item)]),
      ...operations.map(item=>['운영 이력',item.id,JSON.stringify(item)]),
      ...Object.entries(pickups.val() || {}).map(([id,value])=>['수령 기록',id,JSON.stringify(value)]),
      ...Object.entries(rtdbLogs.val() || {}).flatMap(([category, entries]) => Object.entries(entries || {}).map(([id, value]) => ['Realtime Database', `logs/${category}/${id}`, JSON.stringify(value)]))
    ];
    return { filename: `전체데이터_${date}.csv`, content: csvRows(['저장소', '경로', '데이터(JSON)'], rows) };
  }
  if (type === 'events') {
    const history = await historyRows('events');
    const headers = ['기록번호', '예약번호', '종류', '시각', '처리자', '대상기록', '늦음(초)', '메모'];
    const rows = history.map(value => { return [value.eventNo, value.reservationNo, value.type, koreaDate(value.occurredAt), value.actorNameSnapshot || value.actorUid || value.actorType, value.targetEventId, value.lateSeconds, value.memo]; });
    return { filename: `이력_${date}.csv`, content: csvRows(headers, rows) };
  }
  if (type === 'operations') {
    const history = await historyRows('operations');
    const headers = ['시각', '일', '처리자', '내용'];
    const rows = history.map(value => { return [koreaDate(value.occurredAt), value.type, value.actorNameSnapshot, value.content]; });
    return { filename: `운영기록_${date}.csv`, content: csvRows(headers, rows) };
  }
  if (type === 'summary') {
    const snapshot = await db.collection('reservation/council/tickets').orderBy('createdAt').get();
    const headers = ['예약번호', '학번', '이름', '메뉴', '가격', '신청시각', '신청 때 앞 팀 수', '예상 대기(분)', '수령시각', '최종상태', '걸린 시간(분)', '보류 횟수', '늦음(초)', '다시조회 횟수', '테스트'];
    const rows = await Promise.all(snapshot.docs.map(async (item) => {
      const value = item.data();
      const events = await historyRows('events',item.id);
      const pickup = events.find((entry) => entry.type === 'pickup' && entry.lateSeconds != null);
      const duration = value.pickupAt && value.createdAt ? ((value.pickupAt.toMillis() - value.createdAt.toMillis()) / 60000).toFixed(1) : '';
      return [value.reservationNo, value.studentIdNormalized, value.studentName, value.menuName || '', value.menuPrice || 0, koreaDate(value.createdAt), value.queueIndexAtCreation, value.estimatedWaitMinutes, koreaDate(value.pickupAt), value.currentStatus, duration, value.holdCount, pickup?.lateSeconds ?? '', value.relookupCount || 0, value.test ? '예' : '아니오'];
    }));
    return { filename: `요약_${date}.csv`, content: csvRows(headers, rows) };
  }
  throw new HttpsError('invalid-argument', 'CSV 종류가 올바르지 않습니다.');
});


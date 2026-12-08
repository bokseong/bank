import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getDatabase } from 'firebase-admin/database';
import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2/options';
import { normalizeStudentId, normalizeName, normalizeReservationAccessCode, csvRows, koreaDate } from './lib.js';
import { availableMenuItems, findMenu } from './menu.js';

if (!getApps().length) initializeApp();
setGlobalOptions({ region: 'asia-northeast3', maxInstances: 20, timeoutSeconds: 60, invoker: 'public' });

function checkedCall(options, handler) {
  if (typeof options === 'function') return onCall({ enforceAppCheck: true }, options);
  return onCall({ ...options, enforceAppCheck: true }, handler);
}

const db = getFirestore('reservation');
const auth = getAuth();
const QUEUED = ['waiting', 'called', 'held'];
const ACTIVE = [...QUEUED, 'preparing', 'ready'];
const BOOTSTRAP_ADMINS = new Set(['github.jwastro09@gmail.com']);
const SETTINGS_REF = db.doc('settings/event');
const CUSTOMER_PAGE_URL = 'https://bokseong.github.io/bank/reservation/';
const BANK_CHECKOUT_URL = 'https://asia-northeast3-hs-bokseong.cloudfunctions.net/createReservationCheckout';
const reservationPaymentSecret = defineSecret('RESERVATION_PAYMENT_SHARED_SECRET');
const rtdb = getDatabase(undefined, 'https://hs-bokseong-default-rtdb.asia-southeast1.firebasedatabase.app');

const DEFAULT_SETTINGS = {
  eventName: '2026 복성고 학술문화제',
  serviceName: '학생회 부스',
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
  return request.auth;
}

async function ensureSettings() {
  const snapshot = await SETTINGS_REF.get();
  if (snapshot.exists) return snapshot.data();
  await SETTINGS_REF.set(DEFAULT_SETTINGS);
  return (await SETTINGS_REF.get()).data();
}

async function ensureMemberProfile(request) {
  const user = requireAuth(request);
  const ref = db.doc(`staffProfiles/${user.uid}`);
  let snapshot = await ref.get();
  const email = String(user.token.email || '').toLowerCase();
  // The bootstrap identity must prove ownership of its email. This keeps both
  // verified Google and verified email/password sign-in compatible.
  const absoluteAdmin = BOOTSTRAP_ADMINS.has(email) && user.token.email_verified === true;
  if (absoluteAdmin && (!snapshot.exists || snapshot.data().role !== 'admin' || snapshot.data().active !== true)) {
    await ref.set({ name: user.token.name || snapshot.data()?.name || '총괄 관리자', email, role: 'admin', active: true, createdAt: snapshot.data()?.createdAt || FieldValue.serverTimestamp(), bootstrap: true, absoluteAdmin: true }, { merge: true });
    snapshot = await ref.get();
  }
  if (!snapshot.exists) {
    // Any newly authenticated person starts as a regular member.  Privileges
    // can only be granted later by an existing first-grade administrator.
    await ref.set({
      name: String(user.token.name || '').trim().slice(0, 30) || '일반 회원',
      email: email || null,
      role: 'member',
      active: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    snapshot = await ref.get();
  }
  return { user, snapshot, email, absoluteAdmin };
}

async function requireBankStaffAccess(uid, openSession) {
  const bankRef = getFirestore().doc(`users/${uid}`);
  if (openSession) {
    // Serialize session grants with suspension updates in the reservation database.
    const ref = db.doc(`bankAccess/${uid}`);
    const allowed = await db.runTransaction(async tx => {
      const previous = await tx.get(ref);
      const bank = await bankRef.get();
      // Existing reservation-only staff may sign in until a linked bank account is suspended or removed.
      const active = bank.exists ? bank.get('status') === 'active' : previous.data()?.allowed !== false;
      if (previous.data()?.allowed !== active) tx.set(ref, { allowed: active });
      return active;
    });
    if (allowed) return;
  } else {
    const [bank, access] = await Promise.all([bankRef.get(), db.doc(`bankAccess/${uid}`).get()]);
    if (bank.exists ? bank.get('status') === 'active' : access.data()?.allowed !== false) return;
  }
  throw new HttpsError('permission-denied', '은행 계정의 예약 운영 권한이 중지되었습니다.');
}

async function getProfile(request, role = 'staff', openSession = false) {
  const { user, snapshot, email, absoluteAdmin } = await ensureMemberProfile(request);
  if (!snapshot.exists || snapshot.data().active !== true) throw new HttpsError('permission-denied', '활성화된 직원 계정이 아닙니다.');
  const profile = snapshot.data();
  if (!['staff', 'admin'].includes(profile.role)) throw new HttpsError('permission-denied', '직원 권한이 없습니다.');
  if (role === 'admin' && profile.role !== 'admin') throw new HttpsError('permission-denied', '1급 관리자만 사용할 수 있습니다.');
  await requireBankStaffAccess(user.uid, openSession);
  return { uid: user.uid, email, ...profile, absoluteAdmin };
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

async function writeRtdbLog(category, data) {
  await rtdb.ref(`logs/${category}`).push({ ...data, occurredAt: Date.now() });
}

async function writeRtdbLogSafely(category, data) {
  try { await writeRtdbLog(category, data); }
  catch (error) { console.error('RTDB audit log write failed', { category, message: error.message }); }
}

function eventTimeMillis(value, fallback) {
  const milliseconds = value?.toMillis?.();
  return Number.isFinite(milliseconds) ? milliseconds : fallback;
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

async function sendReadyNotification(reservationId, reservation) {
  const devices = await db.collection(`reservations/${reservationId}/notificationTokens`).get();
  const tokens = devices.docs.map((item) => ({ ref: item.ref, token: String(item.data().fcmToken || '') })).filter((item) => item.token);
  if (!tokens.length) return { sent: 0 };

  const response = await getMessaging().sendEachForMulticast({
    tokens: tokens.map((item) => item.token),
    notification: {
      title: '복성고 학생회 부스 · 조리 완료',
      body: `${reservation.reservationNo} ${reservation.menuName}이(가) 준비됐어요. 지금 받아 주세요.`
    },
    data: { reservationId, link: CUSTOMER_PAGE_URL },
    webpush: { fcmOptions: { link: CUSTOMER_PAGE_URL } }
  });
  const stale = response.responses
    .map((result, index) => ({ result, ref: tokens[index].ref }))
    .filter(({ result }) => ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(result.error?.code));
  await Promise.all(stale.map(({ ref }) => ref.delete()));
  return { sent: response.successCount };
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
  const ref = db.doc(`counters/${counterName}`);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const value = (snapshot.exists ? Number(snapshot.data().value) : 0) + 1;
    transaction.set(ref, { value }, { merge: true });
    return `${prefix}-${String(value).padStart(4, '0')}`;
  });
}

async function addReservationEvent(transaction, reservationRef, reservation, input) {
  if (input.trackAsLastEvent !== false && reservation.lastEventId) transaction.set(db.doc(`reservationEvents/${reservation.lastEventId}`), { undoable: false }, { merge: true });
  const eventRef = db.collection('reservationEvents').doc();
  const event = {
    eventNo: input.eventNo,
    reservationId: reservationRef.id,
    reservationNo: reservation.reservationNo,
    type: input.type,
    occurredAt: FieldValue.serverTimestamp(),
    actorType: input.actorType,
    actorUid: input.actorUid || null,
    actorNameSnapshot: input.actorName,
    targetEventId: input.targetEventId || null,
    lateSeconds: input.lateSeconds ?? null,
    memo: input.memo || null,
    operationId: input.operationId,
    previousSnapshot: input.previousSnapshot || null,
    undoable: Boolean(input.undoable)
  };
  transaction.set(eventRef, event);
  return { eventRef, eventNo: input.eventNo };
}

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
  const snapshot = await transaction.get(db.collection('reservations').where('currentStatus', 'in', ACTIVE).orderBy('queueOrder'));
  let queue = snapshot.docs.map((item) => ({ ref: item.ref, id: item.id, ...item.data() }));
  if (mutation?.removeId) queue = queue.filter((item) => item.id !== mutation.removeId);
  if (mutation?.moveToEndId) {
    const item = queue.find((entry) => entry.id === mutation.moveToEndId);
    queue = queue.filter((entry) => entry.id !== mutation.moveToEndId);
    if (item) queue.push({ ...item, queueOrder: mutation.queueOrder });
  }
  if (mutation?.restore) {
    queue = queue.filter((item) => item.id !== mutation.restore.id);
    queue.push(mutation.restore);
    queue.sort((a, b) => Number(a.queueOrder || 0) - Number(b.queueOrder || 0));
  }
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index];
    const currentStatus = index === 0 ? item.currentStatus : 'waiting';
    const updates = { currentStatus, teamsAhead: index, queueOrder: item.queueOrder };
    transaction.set(item.ref, updates, { merge: true });
  }
  return queue;
}

async function writeOperationEvent(data) {
  await db.collection('operationEvents').add({ ...data, occurredAt: FieldValue.serverTimestamp() });
  await writeRtdbLogSafely('operations', data);
}

export const getPublicSettings = checkedCall(async () => {
  const settings = await ensureSettings();
  const now = Date.now();
  const end = settings.reservationEndAt?.toMillis?.() || Number.MAX_SAFE_INTEGER;
  return {
    eventName: settings.eventName,
    serviceName: settings.serviceName,
    menus: availableMenuItems().map(({ id, name, price, description, emoji }) => ({ id, name, price, description, emoji })),
    acceptingReservations: settings.acceptingReservations === true,
    acceptingNow: settings.acceptingReservations === true && now >= eventTimeMillis(settings.reservationStartAt, Number.MAX_SAFE_INTEGER) && now <= end,
    reservationStartAt: settings.reservationStartAt?.toDate?.().toISOString(),
    reservationEndAt: settings.reservationEndAt?.toDate?.().toISOString(),
    notice: settings.notice || '',
    breakActive: settings.breakActive === true,
    breakReason: settings.breakReason || null,
    breakPlannedEndAt: settings.breakPlannedEndAt?.toDate?.().toISOString() || null,
    noShowGraceSeconds: settings.noShowGraceSeconds ?? 60,
    noShowListSeconds: settings.noShowListSeconds ?? 180
  };
});

export const createReservation = checkedCall(async (request) => {
  let studentId;
  let studentName;
  try { studentId = normalizeStudentId(request.data?.studentId); studentName = normalizeName(request.data?.studentName); }
  catch (error) { throw new HttpsError('invalid-argument', error.message); }
  const token = String(request.data?.customerToken || '');
  const paymentMethod = request.data?.paymentMethod ?? 'points';
  if (!['points', 'onsite'].includes(paymentMethod)) throw new HttpsError('invalid-argument', '결제 방식을 확인해 주세요.');
  let order;
  // Accept the former single-menu payload during the static-site deployment window.
  try { order = normalizeOrderItems(request.data?.items ?? [{ menuId: request.data?.menuId, quantity: 1 }]); }
  catch (error) { throw error instanceof HttpsError ? error : new HttpsError('invalid-argument', '주문 메뉴를 확인해 주세요.'); }
  if (!/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '고객 token 형식이 올바르지 않습니다.');
  const operationId = parseOperationId(request.data?.operationId);
  const recoveryCode = recoveryCodeForToken(token);
  const reservationNo = await allocateNumber('reservation', 'R');
  const eventNo = await allocateNumber('reservationEvent', 'H');
  const queueNo = paymentMethod === 'onsite' ? await allocateNumber('queue', 'Q') : null;
  const result = await db.runTransaction(async (transaction) => {
    const operationRef = db.doc(`operations/${operationId}`);
    const operationSnapshot = await transaction.get(operationRef);
    if (operationSnapshot.exists) {
      if (operationSnapshot.data().customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '예약 요청 정보가 일치하지 않습니다.');
      return operationSnapshot.data().result;
    }
    const settingsSnapshot = await transaction.get(SETTINGS_REF);
    if (!settingsSnapshot.exists) throw new HttpsError('failed-precondition', '행사 설정이 아직 준비되지 않았습니다.');
    const settings = settingsSnapshot.data();
    const now = Date.now();
    if (settings.acceptingReservations !== true || now < eventTimeMillis(settings.reservationStartAt, Number.MAX_SAFE_INTEGER) || now > eventTimeMillis(settings.reservationEndAt, 0)) {
      throw new HttpsError('failed-precondition', '현재는 새 예약을 받고 있지 않습니다.');
    }
    const sameStudent = await transaction.get(db.collection('reservations').where('studentIdNormalized', '==', studentId));
    const pending = sameStudent.docs.filter((item) => {
      const data = item.data();
      return data.currentStatus === 'payment_pending' && (now - (data.createdAt?.toMillis?.() || 0)) < 15 * 60 * 1000;
    });
    if (pending.length >= 3) throw new HttpsError('resource-exhausted', '미결제 예약은 최대 3건까지 만들 수 있습니다. 기존 예약을 결제하거나 15분 뒤 다시 시도해 주세요.');
    const recent = sameStudent.docs.some((item) => now - (item.data().createdAt?.toMillis?.() || 0) < 15 * 1000);
    if (recent) throw new HttpsError('resource-exhausted', '연속 예약은 15초 뒤에 다시 시도해 주세요.');
    const active = paymentMethod === 'onsite' ? await transaction.get(db.collection('reservations').where('currentStatus', 'in', ACTIVE).orderBy('queueOrder')) : null;
    const ref = db.collection('reservations').doc();
    const reservation = {
      reservationNo, studentIdNormalized: studentId, studentName,
      // Keep the legacy fields for existing views/exports; menuPrice is now the order total.
      menuId: order.items[0].menuId, menuName: order.menuName, menuPrice: order.totalPrice,
      items: order.items, itemCount: order.itemCount,
      createdAt: FieldValue.serverTimestamp(), queueIndexAtCreation: active?.size ?? null,
      estimatedWaitMinutes: null, test: false,
      currentStatus: active ? 'waiting' : 'payment_pending', queueOrder: queueNo ? Number(queueNo.split('-')[1]) : null, teamsAhead: active?.size ?? null,
      holdCount: 0, customerUid: null, customerTokenHash: hashToken(token), recoveryCodeHash: hashToken(recoveryCode),
      pickupAt: null, missedAt: null, cancelMemo: null, lastEventId: null,
      requiredCookUids: [], completedCookUids: [], paymentMethod, paymentStatus: paymentMethod === 'onsite' ? 'onsite_unpaid' : 'pending', paymentCheckoutId: null, paymentTransactionId: null,
      cookingStartedAt: null
    };
    const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type: 'apply', actorType: 'customer', actorUid: null, actorName: '본인', operationId, undoable: false });
    reservation.lastEventId = added.eventRef.id;
    transaction.set(ref, reservation);
    const publicData = { ...publicReservation(ref.id, { ...reservation, createdAt: Timestamp.now() }) };
    const operationResult = { created: true, reservation: publicData };
    transaction.set(operationRef, { result: operationResult, customerTokenHash: hashToken(token), createdAt: FieldValue.serverTimestamp() });
    return operationResult;
  });
  await writeRtdbLogSafely('reservations', { action: 'apply', reservationNo, studentIdNormalized: studentId, studentName, items: order.items, itemCount: order.itemCount, menuName: order.menuName, menuPrice: order.totalPrice, paymentMethod });
  return { ...result, recoveryCode };
});

export const startReservationPayment = checkedCall({ secrets: [reservationPaymentSecret] }, async (request) => {
  const reservationId = String(request.data?.reservationId || '').trim();
  const token = String(request.data?.customerToken || '');
  if (!reservationId || !/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '예약 결제 정보가 올바르지 않습니다.');
  const reservationRef = db.doc(`reservations/${reservationId}`);
  const paymentSessionRef = db.doc(`paymentSessions/${reservationId}`);
  const snapshot = await reservationRef.get();
  if (!snapshot.exists) throw new HttpsError('not-found', '예약을 찾을 수 없습니다.');
  const reservation = snapshot.data();
  if (reservation.paymentMethod === 'onsite') throw new HttpsError('failed-precondition', '현장 결제 예약입니다.');
  if (reservation.customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '최초 예약 기기에서만 결제를 시작할 수 있습니다.');
  if (reservation.currentStatus !== 'payment_pending') throw new HttpsError('failed-precondition', '결제를 시작할 수 있는 예약 상태가 아닙니다.');
  const settings = await ensureSettings();
  const now = Date.now();
  if (settings.acceptingReservations !== true || now < eventTimeMillis(settings.reservationStartAt, Number.MAX_SAFE_INTEGER) || now > eventTimeMillis(settings.reservationEndAt, 0)) throw new HttpsError('failed-precondition', '현재는 결제를 시작할 수 없습니다.');
  if (now - eventTimeMillis(reservation.createdAt, 0) > 15 * 60 * 1000) {
    await reservationRef.set({ currentStatus: 'expired', paymentStatus: 'expired', expiredAt: FieldValue.serverTimestamp() }, { merge: true });
    throw new HttpsError('failed-precondition', '결제 가능 시간이 지났습니다. 새로 예약해 주세요.');
  }
  // Always ask bank to validate the checkout.  Its endpoint renews an expired
  // unpaid checkout while remaining idempotent for a current checkout.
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

export const confirmBankPayment = onRequest({ region: 'asia-northeast3', secrets: [reservationPaymentSecret], cors: false }, async (request, response) => {
  try {
    const input = verifyBankCallback(request);
    const reservationId = String(input.reservationId || '').trim(), checkoutId = String(input.checkoutId || '').trim(), transactionId = String(input.bankTransactionId || '').trim();
    const amount = Number(input.amount);
    if (!/^[A-Za-z0-9_-]{8,160}$/.test(reservationId) || !/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId) || !/^[A-Za-z0-9_-]{8,160}$/.test(transactionId) || !Number.isSafeInteger(amount) || amount <= 0) throw new HttpsError('invalid-argument', '결제 확인 정보가 올바르지 않습니다.');
    const queueNo = await allocateNumber('queue', 'Q');
    const eventNo = await allocateNumber('reservationEvent', 'H');
    const completed = await db.runTransaction(async (transaction) => {
      const ref = db.doc(`reservations/${reservationId}`), snapshot = await transaction.get(ref);
      const archived = (await rtdb.ref(`archivedPayments/${transactionId}`).get()).val();
      if (archived === reservationId) return false;
      if (archived) throw new HttpsError('already-exists', '이미 처리된 결제 거래입니다.');
      if (!snapshot.exists) throw new HttpsError('not-found', '예약을 찾을 수 없습니다.');
      const reservation = snapshot.data();
      if (reservation.paymentTransactionId === transactionId) return false;
      const existingTransaction = await transaction.get(db.collection('reservations').where('paymentTransactionId', '==', transactionId).limit(1));
      if (!existingTransaction.empty) throw new HttpsError('already-exists', '이미 처리된 결제 거래입니다.');
      if (reservation.currentStatus !== 'payment_pending' || reservation.paymentCheckoutId !== checkoutId || Number(reservation.menuPrice) !== amount) throw new HttpsError('failed-precondition', '예약 결제 상태가 일치하지 않습니다.');
      const active = await transaction.get(db.collection('reservations').where('currentStatus', 'in', ACTIVE).orderBy('queueOrder'));
      const queueOrder = Number(queueNo.split('-')[1]);
      const currentStatus = 'waiting';
      const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type: 'payment_confirmed', actorType: 'system', actorUid: null, actorName: '축제은행', operationId: `bank-${transactionId}`, undoable: false });
      transaction.update(ref, { currentStatus, queueOrder, teamsAhead: active.size, queueIndexAtCreation: active.size, requiredCookUids: [], completedCookUids: [], cookingStartedAt: null, paymentStatus: 'paid', paymentTransactionId: transactionId, paidAt: FieldValue.serverTimestamp(), lastEventId: added.eventRef.id, updatedAt: FieldValue.serverTimestamp() });
      return true;
    });
    if (completed) await writeRtdbLogSafely('reservations', { action: 'payment_confirmed', reservationId, checkoutId, transactionId, amount });
    response.status(200).json({ ok: true });
  } catch (error) {
    response.status(error instanceof HttpsError && error.code === 'permission-denied' ? 403 : 400).json({ error: error.message || '결제 확인을 처리하지 못했습니다.' });
  }
});

export const authorizeBankRefund = onRequest({ region: 'asia-northeast3', secrets: [reservationPaymentSecret], cors: false }, async (request, response) => {
  try {
    const { purpose, reservationId, originalPaymentId, amount } = verifyBankCallback(request);
    if (purpose !== 'refund' || !/^[\w-]{8,160}$/.test(reservationId) || !/^[\w-]{8,160}$/.test(originalPaymentId)) {
      throw new HttpsError('invalid-argument', '잘못된 환불 요청입니다.');
    }
    const ref = db.collection('reservations').doc(reservationId);
    let decision = await db.runTransaction(async tx => {
      const reservation = (await tx.get(ref)).data();
      if (!reservation) return 'missing';
      if (reservation.paymentTransactionId !== originalPaymentId ||
          reservation.menuPrice !== amount) throw new HttpsError('failed-precondition', '원결제 확인 대기 중입니다.');
      if (reservation.bankRefundId === originalPaymentId) return 'approved';
      if (reservation.paymentStatus !== 'paid' || !QUEUED.includes(reservation.currentStatus) ||
          reservation.cookingStartedAt || reservation.cookingCompletedAt) return 'declined';
      // Undo can restore an old snapshot with an empty cookingStartedAt.
      const history = await tx.get(db.collection('reservationEvents').where('reservationId', '==', reservationId));
      if (history.docs.some(doc => {
        const e = doc.data();
        return ['cooking_start', 'cooking_complete'].includes(e.type) || e.previousSnapshot?.cookingStartedAt;
      })) return 'declined';
      await normalizeQueue(tx, { removeId: reservationId });
      tx.update(ref, { currentStatus: 'cancelled', paymentStatus: 'refund_authorized', bankRefundId: originalPaymentId,
        teamsAhead: null, cancelMemo: '축제은행 포인트 환불', lastEventId: null, updatedAt: FieldValue.serverTimestamp() });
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

export const lookupReservation = checkedCall(async (request) => {
  let studentId;
  let studentName;
  let recoveryCode;
  try {
    studentId = normalizeStudentId(request.data?.studentId);
    studentName = normalizeName(request.data?.studentName);
    recoveryCode = normalizeReservationAccessCode(request.data?.recoveryCode);
  }
  catch (error) { throw new HttpsError('invalid-argument', error.message); }
  const snapshot = await db.collection('reservations').where('studentIdNormalized', '==', studentId).get();
  const documents = snapshot.docs
    .filter((item) => item.data().studentName === studentName && item.data().recoveryCodeHash === hashToken(recoveryCode))
    .sort((left, right) => (right.data().createdAt?.toMillis?.() || 0) - (left.data().createdAt?.toMillis?.() || 0));
  if (!documents.length) throw new HttpsError('not-found', '학번과 이름이 일치하는 예약이 없습니다.');
  const document = documents[0];
  if (request.data?.recordLookup !== false) {
    const operationId = parseOperationId(request.data?.operationId);
    const eventNo = await allocateNumber('reservationEvent', 'H');
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(document.ref)).data();
      if (!current || current.currentStatus === 'picked_up') return;
      await addReservationEvent(transaction, document.ref, current, { eventNo, type: 'relookup', actorType: 'customer', actorUid: request.auth?.uid || null, actorName: '본인', operationId, undoable: false, trackAsLastEvent: false });
      transaction.update(document.ref, { relookupCount: FieldValue.increment(1) });
    });
  }
  return { reservation: publicReservation(document.id, document.data()), reservations: documents.map((item) => publicReservation(item.id, item.data())), recoveredViewOnly: true };
});

export const getCustomerReservation = checkedCall(async (request) => {
  const reservationId = String(request.data?.reservationId || '');
  const token = String(request.data?.customerToken || '');
  if (!reservationId || !/^[0-9a-f]{64}$/i.test(token)) throw new HttpsError('invalid-argument', '예약 token이 올바르지 않습니다.');
  const snapshot = await db.doc(`reservations/${reservationId}`).get();
  if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
  if (snapshot.data().customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '예약 token이 일치하지 않습니다.');
  return { reservation: publicReservation(snapshot.id, snapshot.data()) };
});

export const registerNotificationDevice = checkedCall(async (request) => {
  const reservationId = String(request.data?.reservationId || '');
  const customerToken = String(request.data?.customerToken || '');
  const deviceKey = String(request.data?.deviceKey || '');
  const fcmToken = String(request.data?.fcmToken || '');
  if (!reservationId || !/^[0-9a-f]{64}$/i.test(customerToken)) throw new HttpsError('invalid-argument', '예약 token이 올바르지 않습니다.');
  if (!/^[0-9a-f]{64}$/i.test(deviceKey)) throw new HttpsError('invalid-argument', '기기 식별키가 올바르지 않습니다.');
  if (fcmToken.length < 100 || fcmToken.length > 4096) throw new HttpsError('invalid-argument', '푸시 알림 token이 올바르지 않습니다.');
  const reservationRef = db.doc(`reservations/${reservationId}`);
  const deviceRef = reservationRef.collection('notificationTokens').doc(hashToken(fcmToken));
  await db.runTransaction(async (transaction) => {
    const [reservation, devices] = await Promise.all([transaction.get(reservationRef), transaction.get(reservationRef.collection('notificationTokens'))]);
    if (!reservation.exists || reservation.data().customerTokenHash !== hashToken(customerToken)) throw new HttpsError('permission-denied', '최초 예약 기기에서만 알림을 연결할 수 있습니다.');
    const deviceKeyHash = hashToken(deviceKey);
    if (reservation.data().currentStatus === 'picked_up') throw new HttpsError('failed-precondition', '수령 완료된 예약입니다.');
    if (reservation.data().notificationDeviceKeyHash && reservation.data().notificationDeviceKeyHash !== deviceKeyHash) throw new HttpsError('permission-denied', '알림은 최초 예약 기기에서만 받을 수 있습니다.');
    for (const document of devices.docs) if (document.id !== deviceRef.id) transaction.delete(document.ref);
    transaction.set(reservationRef, { notificationDeviceKeyHash: deviceKeyHash, notificationDeviceRegisteredAt: FieldValue.serverTimestamp() }, { merge: true });
    transaction.set(deviceRef, { fcmToken, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  return { ok: true };
});

export const cancelOwnReservation = checkedCall(async (request) => {
  const id = String(request.data?.reservationId || '');
  const token = String(request.data?.customerToken || '');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  await db.runTransaction(async (transaction) => {
    const ref = db.doc(`reservations/${id}`);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
    const reservation = snapshot.data();
    if (reservation.customerTokenHash !== hashToken(token)) throw new HttpsError('permission-denied', '최초 예약 기기에서만 취소할 수 있습니다.');
    if (reservation.paymentStatus === 'paid') throw new HttpsError('failed-precondition', '결제 완료 예약은 환불 확인이 필요해 온라인에서 취소할 수 없습니다.');
    if (!QUEUED.includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '조리가 시작되기 전 예약만 취소할 수 있습니다.');
    const previousSnapshot = snapshotState(reservation);
    await normalizeQueue(transaction, { removeId: id });
    const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type: 'cancel', actorType: 'customer', actorUid: null, actorName: '본인', operationId, previousSnapshot, undoable: false });
    transaction.update(ref, { currentStatus: 'cancelled', teamsAhead: null, cancelMemo: '본인 취소', lastEventId: added.eventRef.id, updatedAt: FieldValue.serverTimestamp() });
  });
  await writeRtdbLogSafely('reservations', { action: 'cancel', reservationId: id, actorType: 'customer' });
  return { ok: true };
});

export const getStaffSession = checkedCall(async (request) => {
  const profile = await getProfile(request, 'staff', true);
  await ensureSettings();
  return { profile: { uid: profile.uid, name: profile.name, email: profile.email, role: profile.role, active: profile.active, absoluteAdmin: profile.absoluteAdmin === true } };
});

// Used by future customer login screens as well as allowing a newly logged-in
// person to be recorded before any privilege check.  This intentionally never
// returns other members' data or grants staff access.
export const getMemberSession = checkedCall(async (request) => {
  const { snapshot, email, absoluteAdmin, user } = await ensureMemberProfile(request);
  const profile = snapshot.data();
  if (profile.active !== true) throw new HttpsError('permission-denied', '비활성화된 계정입니다.');
  if (['staff', 'admin'].includes(profile.role)) await requireBankStaffAccess(user.uid, false);
  return { profile: { uid: user.uid, name: profile.name, email, role: profile.role, active: true, absoluteAdmin } };
});

export const staffAction = checkedCall(async (request) => {
  const profile = await getProfile(request);
  const reservationId = String(request.data?.reservationId || '');
  const action = String(request.data?.action || '');
  if (!['cooking_start', 'cooking_complete', 'pickup', 'no_show', 'hold', 'cancel'].includes(action)) throw new HttpsError('invalid-argument', '지원하지 않는 처리입니다.');
  if (profile.role !== 'admin') throw new HttpsError('permission-denied', '2급 관리자는 예약 조회만 할 수 있습니다.');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  const queueNo = action === 'hold' ? await allocateNumber('queue', 'Q') : null;
  let completedReservation = null;
  let completionResult = { allCompleted: false, remainingCount: 0 };
  await db.runTransaction(async (transaction) => {
    const operationRef = db.doc(`operations/${operationId}`);
    if ((await transaction.get(operationRef)).exists) return;
    const ref = db.doc(`reservations/${reservationId}`);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpsError('not-found', '예약이 없습니다.');
    const reservation = snapshot.data();
    const settings = (await transaction.get(SETTINGS_REF)).data();
    if (action === 'cancel' && reservation.paymentStatus === 'paid') throw new HttpsError('failed-precondition', '결제 완료 예약은 환불 확인이 필요해 온라인에서 취소할 수 없습니다.');
    const previousSnapshot = snapshotState(reservation);
    let nextStatus = action === 'cooking_start' ? 'preparing' : action === 'cooking_complete' ? 'preparing' : action === 'pickup' ? 'picked_up' : action === 'no_show' ? 'no_show' : action === 'cancel' ? 'cancelled' : 'waiting';
    let lateSeconds = null;
    if (action === 'cooking_start' && reservation.currentStatus !== 'waiting') {
      throw new HttpsError('failed-precondition', '대기 중인 예약만 조리 시작 처리할 수 있습니다.');
    } else if (action === 'cooking_complete' && reservation.currentStatus !== 'preparing') {
      throw new HttpsError('failed-precondition', '조리 중인 예약만 조리 완료할 수 있습니다.');
    } else if (reservation.currentStatus === 'no_show' && action === 'pickup') {
      lateSeconds = Math.floor((Date.now() - reservation.missedAt.toMillis()) / 1000);
      if (lateSeconds > Number(settings.noShowGraceSeconds || 60)) throw new HttpsError('failed-precondition', '미수령 후 수령 가능 시간이 지났습니다.');
    } else if (!ACTIVE.includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '현재 상태에서는 처리할 수 없습니다.');
    if (action === 'pickup' && !['ready', 'no_show'].includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '조리 완료된 예약만 수령 처리할 수 있습니다.');
    if (action === 'no_show' && reservation.currentStatus !== 'ready') throw new HttpsError('failed-precondition', '조리 완료된 예약만 미수령 처리할 수 있습니다.');
    if (action === 'hold' && !['waiting', 'preparing'].includes(reservation.currentStatus)) throw new HttpsError('failed-precondition', '대기 중인 예약만 보류할 수 있습니다.');
    if (action === 'hold') {
      if (reservation.holdCount >= Number(settings.maxHoldCount ?? 2)) throw new HttpsError('failed-precondition', '보류 최대 횟수를 넘었습니다.');
      const active = await transaction.get(db.collection('reservations').where('currentStatus', 'in', ACTIVE));
      if (active.size <= 1) throw new HttpsError('failed-precondition', '대기 팀이 1팀뿐이라 보류할 수 없습니다.');
    }
    const type = action === 'pickup' ? 'pickup' : action;
    const updates = { currentStatus: nextStatus, updatedAt: FieldValue.serverTimestamp() };
    if (action !== 'hold') updates.teamsAhead = null;
    if (action === 'pickup') updates.pickupAt = FieldValue.serverTimestamp();
    if (action === 'no_show') updates.missedAt = FieldValue.serverTimestamp();
    if (action === 'cooking_start') {
      updates.cookingStartedAt = FieldValue.serverTimestamp();
      updates.requiredCookUids = [];
      updates.completedCookUids = [];
    }
    if (action === 'cooking_complete') {
      updates.requiredCookUids = [];
      updates.completedCookUids = [profile.uid];
      completionResult = { allCompleted: true, remainingCount: 0 };
      updates.currentStatus = 'ready';
      updates.cookingCompletedAt = FieldValue.serverTimestamp();
      completedReservation = { reservationNo: reservation.reservationNo, menuName: reservation.menuName };
    }
    if (action === 'cancel') updates.cancelMemo = '직원 취소';
    if (action === 'hold') {
      updates.queueOrder = Number(queueNo.split('-')[1]); updates.holdCount = FieldValue.increment(1);
      await normalizeQueue(transaction, { moveToEndId: reservationId, queueOrder: updates.queueOrder });
    } else if (['pickup', 'no_show', 'cancel'].includes(action) && ACTIVE.includes(reservation.currentStatus)) await normalizeQueue(transaction, { removeId: reservationId });
    const added = await addReservationEvent(transaction, ref, reservation, { eventNo, type, actorType: 'staff', actorUid: profile.uid, actorName: profile.name, operationId, previousSnapshot, lateSeconds, memo: action === 'cancel' ? '직원 취소' : null, undoable: action !== 'pickup' });
    if (action === 'pickup') transaction.create(db.doc(`pickupArchives/${reservationId}`), { operationId });
    updates.lastEventId = added.eventRef.id;
    transaction.update(ref, updates);
    transaction.set(operationRef, { reservationId, result: { ok: true }, createdAt: FieldValue.serverTimestamp() });
  });
  if (action === 'pickup') return { ok: true };
  await writeRtdbLogSafely('reservations', { action, reservationId, actorUid: profile.uid, actorName: profile.name, allCompleted: completionResult.allCompleted, remainingCount: completionResult.remainingCount });
  if (completedReservation) {
    try { await sendReadyNotification(reservationId, completedReservation); }
    catch (error) { console.error('Ready notification delivery failed', { reservationId, message: error.message }); }
  }
  return { ok: true, ...completionResult };
});

// A durable job is committed with pickup. A failed RTDB write leaves the
// source intact. A repeated delivery resumes cleanup using the same receipt.
export const archivePickup = onDocumentCreated({
  document: 'pickupArchives/{id}', database: 'reservation', retry: true
}, async (event) => {
  const id = event.params.id;
  const ref = db.doc(`reservations/${id}`);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const data = snapshot.data();
  if (data.currentStatus !== 'picked_up') throw new Error('Unexpected pickup state');
  const history = await db.collection('reservationEvents').where('reservationId', '==', id).get();
  const archive = rtdb.ref(`logs/pickups/${id}`);
  const receipt = {
    ...publicReservation(id, data), paymentMethod: data.paymentMethod || 'points',
    paymentStatus: data.paymentStatus, pickupAt: data.pickupAt.toMillis(),
    paymentTransactionId: data.paymentTransactionId || null,
    events: history.docs.map(doc => ({ ...doc.data(), occurredAt: doc.data().occurredAt.toMillis() }))
  };
  // Preserve the first complete snapshot even after a partially completed cleanup.
  await archive.transaction(previous => previous || JSON.parse(JSON.stringify(receipt)));
  if (data.paymentTransactionId) await rtdb.ref(`archivedPayments/${data.paymentTransactionId}`).set(id);
  const [tokens, creates, actions] = await Promise.all([
    ref.collection('notificationTokens').get(),
    db.collection('operations').where('result.reservation.id', '==', id).get(),
    db.collection('operations').where('reservationId', '==', id).get()
  ]);
  const writer = db.bulkWriter();
  const refs = [...tokens.docs, ...creates.docs, ...actions.docs].map(doc => doc.ref);
  // Older staff action receipts predate the reservationId field.
  for (const doc of history.docs) {
    const entry = doc.data();
    if (entry.actorType === 'staff' && ['cooking_start','cooking_complete','hold','pickup','no_show','cancel'].includes(entry.type) && /^[0-9a-f-]{20,64}$/i.test(entry.operationId)) {
      refs.push(db.doc(`operations/${entry.operationId}`));
    }
  }
  const deletes = Promise.all([...new Set(refs.map(item => item.path))].map(path => writer.delete(db.doc(path))));
  await Promise.all([deletes, writer.close()]);
  const eventsWriter = db.bulkWriter();
  const eventDeletes = Promise.all(history.docs.map(doc => eventsWriter.delete(doc.ref)));
  await Promise.all([eventDeletes, eventsWriter.close()]);
  const batch = db.batch();
  batch.delete(db.doc(`paymentSessions/${id}`));
  batch.delete(ref);
  batch.delete(event.data.ref);
  await batch.commit();
});

export const undoReservationEvent = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const eventId = String(request.data?.eventId || '');
  const operationId = parseOperationId(request.data?.operationId);
  const eventNo = await allocateNumber('reservationEvent', 'H');
  await db.runTransaction(async (transaction) => {
    const eventRef = db.doc(`reservationEvents/${eventId}`);
    const eventSnapshot = await transaction.get(eventRef);
    if (!eventSnapshot.exists) throw new HttpsError('not-found', '기록이 없습니다.');
    const event = eventSnapshot.data();
    const reservationRef = db.doc(`reservations/${event.reservationId}`);
    const reservationSnapshot = await transaction.get(reservationRef);
    const reservation = reservationSnapshot.data();
    if (reservation.lastEventId !== eventId || event.undoable !== true || !event.previousSnapshot) throw new HttpsError('failed-precondition', '가장 최근 상태 변경 기록만 되돌릴 수 있습니다.');
    if (ACTIVE.includes(event.previousSnapshot.currentStatus)) await normalizeQueue(transaction, { restore: { id: reservationRef.id, ref: reservationRef, ...event.previousSnapshot } });
    else if (ACTIVE.includes(reservation.currentStatus)) await normalizeQueue(transaction, { removeId: reservationRef.id });
    const added = await addReservationEvent(transaction, reservationRef, reservation, { eventNo, type: 'undo', actorType: 'staff', actorUid: profile.uid, actorName: profile.name, operationId, targetEventId: eventId, undoable: false });
    const restored = { ...event.previousSnapshot, lastEventId: added.eventRef.id, updatedAt: FieldValue.serverTimestamp() };
    transaction.update(reservationRef, restored);
  });
  return { ok: true };
});

export const setSoldOut = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const mode = String(request.data?.mode || '');
  if (!['stop_new', 'cancel_waiting', 'reopen'].includes(mode)) throw new HttpsError('invalid-argument', '지원하지 않는 모드입니다.');
  const operationId = parseOperationId(request.data?.operationId);
  await SETTINGS_REF.set({ acceptingReservations: mode === 'reopen', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  let cancelled = 0;
  if (mode === 'cancel_waiting') {
    const active = await db.collection('reservations').where('currentStatus', 'in', QUEUED).get();
    for (const document of active.docs) {
      const eventNo = await allocateNumber('reservationEvent', 'H');
      await db.runTransaction(async (transaction) => {
        const fresh = await transaction.get(document.ref);
        if (!fresh.exists || !QUEUED.includes(fresh.data().currentStatus) || fresh.data().paymentStatus === 'paid') return;
        const reservation = fresh.data();
        const added = await addReservationEvent(transaction, document.ref, reservation, { eventNo, type: 'cancel', actorType: 'staff', actorUid: profile.uid, actorName: profile.name, operationId, previousSnapshot: snapshotState(reservation), memo: '재료 소진', undoable: true });
        transaction.update(document.ref, { currentStatus: 'cancelled', teamsAhead: null, cancelMemo: '재료 소진', lastEventId: added.eventRef.id, updatedAt: FieldValue.serverTimestamp() });
        cancelled += 1;
      });
    }
  }
  await writeOperationEvent({ type: mode === 'reopen' ? '예약 다시 받기' : mode === 'stop_new' ? '새 예약 막음' : '재료 소진', actorUid: profile.uid, actorNameSnapshot: profile.name, content: mode === 'cancel_waiting' ? `대기 ${cancelled}팀 취소` : '', operationId });
  return { ok: true, cancelled };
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
    eventName, serviceName, notice: String(data.notice || '').trim().slice(0, 100),
    reservationStartAt: Timestamp.fromDate(start), reservationEndAt: Timestamp.fromDate(end), acceptingReservations: data.acceptingReservations === true,
    noShowGraceSeconds: Math.max(10, Math.min(600, Number.isFinite(Number(data.noShowGraceSeconds)) ? Number(data.noShowGraceSeconds) : 60)),
    noShowListSeconds: Math.max(30, Math.min(3600, Number.isFinite(Number(data.noShowListSeconds)) ? Number(data.noShowListSeconds) : 180)),
    maxHoldCount: Math.max(0, Math.min(10, Number.isFinite(Number(data.maxHoldCount)) ? Number(data.maxHoldCount) : 2)), updatedAt: FieldValue.serverTimestamp()
  };
  await SETTINGS_REF.set(updates, { merge: true });
  await writeOperationEvent({ type: '설정 변경', actorUid: profile.uid, actorNameSnapshot: profile.name, content: JSON.stringify({ ...updates, reservationStartAt: start.toISOString(), reservationEndAt: end.toISOString(), updatedAt: undefined }), operationId: parseOperationId(data.operationId) });
  return { ok: true };
});

export const manageBreak = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const action = String(request.data?.action || '');
  const operationId = parseOperationId(request.data?.operationId);
  const settings = await ensureSettings();
  const now = Timestamp.now();
  let update;
  if (action === 'start') {
    const reason = String(request.data?.reason || '').trim().slice(0, 30);
    const minutes = Math.max(1, Math.min(60, Number(request.data?.minutes) || 10));
    if (!reason) throw new HttpsError('invalid-argument', '쉬는 시간 사유를 입력해 주세요.');
    update = { breakActive: true, breakReason: reason, breakStartedAt: now, breakPlannedEndAt: Timestamp.fromMillis(now.toMillis() + minutes * 60000), breakEndedAt: null };
  } else if (action === 'extend') {
    if (!settings.breakActive) throw new HttpsError('failed-precondition', '현재 쉬는 시간이 아닙니다.');
    update = { breakPlannedEndAt: Timestamp.fromMillis(settings.breakPlannedEndAt.toMillis() + 5 * 60000) };
  } else if (action === 'end') {
    if (!settings.breakActive) throw new HttpsError('failed-precondition', '현재 쉬는 시간이 아닙니다.');
    update = { breakActive: false, breakEndedAt: now };
  } else throw new HttpsError('invalid-argument', '지원하지 않는 쉬는 시간 작업입니다.');
  await SETTINGS_REF.set({ ...update, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await writeOperationEvent({ type: action === 'start' ? '쉬는 시간 시작' : action === 'extend' ? '쉬는 시간 연장' : '쉬는 시간 끝', actorUid: profile.uid, actorNameSnapshot: profile.name, content: action === 'start' ? `${update.breakReason} · ${request.data.minutes}분` : '', operationId });
  return { ok: true };
});

export const createStaffUser = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const email = String(request.data?.email || '').trim().toLowerCase();
  const password = String(request.data?.password || '');
  const name = String(request.data?.name || '').trim().slice(0, 30);
  const role = request.data?.role === 'admin' ? 'admin' : 'staff';
  if (!email.includes('@') || password.length < 8 || name.length < 2) throw new HttpsError('invalid-argument', '직원 이름, 이메일, 8자 이상 임시 비밀번호를 확인해 주세요.');
  const user = await auth.createUser({ email, password, displayName: name, disabled: false });
  await db.doc(`staffProfiles/${user.uid}`).set({ name, email, role, active: true, createdAt: FieldValue.serverTimestamp(), createdBy: profile.uid });
  await writeOperationEvent({ type: '직원 계정 추가', actorUid: profile.uid, actorNameSnapshot: profile.name, content: `${name} · ${role}`, operationId: parseOperationId(request.data?.operationId) });
  return { uid: user.uid };
});

export const updateStaffProfile = checkedCall(async (request) => {
  const profile = await getProfile(request, 'admin');
  const uid = String(request.data?.uid || '');
  if (!uid) throw new HttpsError('invalid-argument', '직원 UID가 필요합니다.');
  const target = await db.doc(`staffProfiles/${uid}`).get();
  if (!target.exists) throw new HttpsError('not-found', '대상 관리자 계정을 찾을 수 없습니다.');
  const targetEmail = String(target.data()?.email || '').toLowerCase();
  if (BOOTSTRAP_ADMINS.has(targetEmail) && (request.data.role != null || request.data.active != null)) throw new HttpsError('failed-precondition', '절대 관리자 계정은 변경할 수 없습니다.');
  const updates = { updatedAt: FieldValue.serverTimestamp() };
  if (request.data.role != null) {
    if (!['member', 'admin', 'staff'].includes(request.data.role)) throw new HttpsError('invalid-argument', '권한 등급이 올바르지 않습니다.');
    if (uid === profile.uid && request.data.role !== 'admin') throw new HttpsError('failed-precondition', '자기 계정의 1급 관리자 권한은 해제할 수 없습니다.');
    updates.role = request.data.role;
  }
  if (request.data.active != null) {
    if (typeof request.data.active !== 'boolean') throw new HttpsError('invalid-argument', '계정 활성 상태가 올바르지 않습니다.');
    if (uid === profile.uid && request.data.active === false) throw new HttpsError('failed-precondition', '자기 계정은 비활성화할 수 없습니다.');
    updates.active = request.data.active;
  }
  if (Object.keys(updates).length === 1) throw new HttpsError('invalid-argument', '변경할 관리자 정보가 없습니다.');
  await db.doc(`staffProfiles/${uid}`).set(updates, { merge: true });
  if (request.data.active != null) await auth.updateUser(uid, { disabled: request.data.active !== true });
  await writeOperationEvent({ type: request.data.active === false ? '직원 계정 비활성화' : '직원 정보 변경', actorUid: profile.uid, actorNameSnapshot: profile.name, content: uid, operationId: parseOperationId(request.data?.operationId) });
  return { ok: true };
});

export const exportCsv = checkedCall({ timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
  await getProfile(request, 'admin');
  const type = String(request.data?.type || '');
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  if (type === 'all') {
    const [reservations, events, operations, rtdbLogs] = await Promise.all([
      db.collection('reservations').get(), db.collection('reservationEvents').get(), db.collection('operationEvents').get(), rtdb.ref('logs').once('value')
    ]);
    const rows = [
      ...reservations.docs.map((item) => ['Firestore', `reservations/${item.id}`, JSON.stringify(item.data())]),
      ...events.docs.map((item) => ['Firestore', `reservationEvents/${item.id}`, JSON.stringify(item.data())]),
      ...operations.docs.map((item) => ['Firestore', `operationEvents/${item.id}`, JSON.stringify(item.data())]),
      ...Object.entries(rtdbLogs.val() || {}).flatMap(([category, entries]) => Object.entries(entries || {}).map(([id, value]) => ['Realtime Database', `logs/${category}/${id}`, JSON.stringify(value)]))
    ];
    return { filename: `전체데이터_${date}.csv`, content: csvRows(['저장소', '경로', '데이터(JSON)'], rows) };
  }
  if (type === 'events') {
    const snapshot = await db.collection('reservationEvents').orderBy('occurredAt').get();
    const headers = ['기록번호', '예약번호', '종류', '시각', '처리자', '대상기록', '늦음(초)', '메모'];
    const rows = snapshot.docs.map((item) => { const value = item.data(); return [value.eventNo, value.reservationNo, value.type, koreaDate(value.occurredAt), value.actorNameSnapshot, value.targetEventId, value.lateSeconds, value.memo]; });
    return { filename: `이력_${date}.csv`, content: csvRows(headers, rows) };
  }
  if (type === 'operations') {
    const snapshot = await db.collection('operationEvents').orderBy('occurredAt').get();
    const headers = ['시각', '일', '처리자', '내용'];
    const rows = snapshot.docs.map((item) => { const value = item.data(); return [koreaDate(value.occurredAt), value.type, value.actorNameSnapshot, value.content]; });
    return { filename: `운영기록_${date}.csv`, content: csvRows(headers, rows) };
  }
  if (type === 'summary') {
    const snapshot = await db.collection('reservations').orderBy('createdAt').get();
    const headers = ['예약번호', '학번', '이름', '메뉴', '가격', '신청시각', '신청 때 앞 팀 수', '예상 대기(분)', '수령시각', '최종상태', '걸린 시간(분)', '보류 횟수', '늦음(초)', '다시조회 횟수', '테스트'];
    const rows = await Promise.all(snapshot.docs.map(async (item) => {
      const value = item.data();
      const events = await db.collection('reservationEvents').where('reservationId', '==', item.id).get();
      const pickup = events.docs.map((entry) => entry.data()).find((entry) => entry.type === 'pickup' && entry.lateSeconds != null);
      const duration = value.pickupAt && value.createdAt ? ((value.pickupAt.toMillis() - value.createdAt.toMillis()) / 60000).toFixed(1) : '';
      return [value.reservationNo, value.studentIdNormalized, value.studentName, value.menuName || '', value.menuPrice || 0, koreaDate(value.createdAt), value.queueIndexAtCreation, value.estimatedWaitMinutes, koreaDate(value.pickupAt), value.currentStatus, duration, value.holdCount, pickup?.lateSeconds ?? '', value.relookupCount || 0, value.test ? '예' : '아니오'];
    }));
    return { filename: `요약_${date}.csv`, content: csvRows(headers, rows) };
  }
  throw new HttpsError('invalid-argument', 'CSV 종류가 올바르지 않습니다.');
});


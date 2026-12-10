import {cancelWithdrawalReservations} from './withdrawal.js';
import {withAuditDetails} from './audit-details.js';
import {festivalCategories, publicBoothCategory} from './booth-categories.js';
import {assignSettlement, boothProfileId} from './booth-settlement.js';
import { readProfile, profileRef, routeRef, profileId, relocateProfile } from './profile-path.js';
import { onInit } from 'firebase-functions/v2';
import {planMissedRefunds, rejectMissedRefund} from './no-show.js';
import { classStates, createBookingTicket, joinBooth, reconcileBoothRefund } from './booth-wait.js';
import { ROOT_ADMIN_EMAIL, hasBoothSession, normalizeRole, paymentRoles, autoTopupRoles, creditOperatorRoles, canCreditRole, isProtectedAccount } from "./bank-roles.js";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp, AggregateField } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { recordPaymentAudit } from "./payment-audit.js";
import { BINGO_CHARACTERS, boardSummary, ticketsFor, refreshCharacterCell, createBoardCells, makeBingoToken, matchingBoothCells, nearestLine, parseBingoToken, verifyBingoToken } from "./bingo-board.js";

// Firebase CLI의 배포 전 코드 분석과 Cloud Functions 런타임 모두에서 RTDB를
// 같은 프로젝트로 초기화한다. URL이 없으면 모듈을 불러오는 단계에서 배포가 중단된다.
initializeApp({ databaseURL: "https://hs-bokseong-default-rtdb.asia-southeast1.firebasedatabase.app" });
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
const rtdb = getDatabase();
const REGION = "asia-northeast3";
export const logPaymentTransaction = onDocumentCreated({
  region: REGION, document: "bank/ledger/transactions/{transactionId}", retry: true,
}, (event) => recordPaymentAudit(event.data, db, rtdb));
const ORDER_TTL_MS = 60 * 1000;
const TOPUP_LOCK_GRACE_MS = 10 * 60 * 1000;
const TOPUP_QUEUE_TTL_MS = 10 * 60 * 1000;
const NOTIFICATION_CLOCK_SKEW_MS = 2 * 60 * 1000;
const CALLBACK_RETRY_MAX_DELAY_MS = 60 * 60 * 1000;
const CALLBACK_LEASE_MS = 30 * 1000;
const TOPUP_PACKAGES = [1000, 2000, 3000, 5000, 10000];
const MIN_MATCH_CODE = 50;
const MAX_MATCH_CODE = 99;
const MAX_NOTIFICATION_AGE_MS = 4 * 60 * 60 * 1000;
const MANUAL_REVIEW_TTL_MS = 24 * 60 * 60 * 1000;
const RESERVATION_CHECKOUT_TTL_MS = 5 * 60 * 1000;
const EXTERNAL_CHECKOUT_TTL_MS = 10 * 60 * 1000;
const RESERVATION_MERCHANT_UID = "reservation-system";
const RESERVATION_CALLBACK_URL = "https://asia-northeast3-hs-bokseong.cloudfunctions.net/confirmBankPayment";
const reservationPaymentSecret = defineSecret("RESERVATION_PAYMENT_SHARED_SECRET");

function requireSignedIn(request) { if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다."); }
function rejectReplayedAppCheck(request) {
  if (request.app?.alreadyConsumed) {
    throw new HttpsError("unauthenticated", "이미 사용된 보안 토큰입니다. 화면을 새로고침한 뒤 다시 시도해 주세요.");
  }
}
const boothManagementRoles = ["admin1", "booth_rep"];
async function requireActiveRole(request, acceptedRoles) {
  requireSignedIn(request);
  const profile = await readProfile(db, request.auth.uid);
  if (!profile.exists || profile.get("systemMerchant") || normalizeRole(profile.get("role")) === "shop" || profile.data().status !== "active" || !acceptedRoles.includes(normalizeRole(profile.data().role))) {
    throw new HttpsError("permission-denied", "이 작업을 수행할 권한이 없습니다.");
  }
  const value = profile.data();
  if (normalizeRole(value.role) === 'booth_rep' && hasBoothSession(value, request.auth) && acceptedRoles !== boothManagementRoles) {
    throw new HttpsError("permission-denied", "일반 모드로 전환하세요.");
  }
  return { ...value, role: normalizeRole(value.role) };
}
function positiveInteger(value, field) { const number = Number(value); if (!Number.isSafeInteger(number) || number <= 0) throw new HttpsError("invalid-argument", `${field}은(는) 양의 정수여야 합니다.`); return number; }
function profileName(value) {
  const name = String(value || "").trim();
  if (!name || name.length > 20) throw new HttpsError("invalid-argument", "이름은 1~20자로 입력해 주세요.");
  return name;
}
function profileStudentId(value) {
  const studentId = String(value || "").trim();
  if (!/^\d{1,10}$/.test(studentId)) throw new HttpsError("invalid-argument", "학번은 숫자 1~10자리로 입력해 주세요.");
  return studentId;
}
function safeSenderName(value) { return String(value || "").replace(/[\r\n]/g, " ").trim().slice(0, 40); }
function eventHash(event) { return crypto.createHash("sha256").update(`${event.deviceId}|${event.notificationKey}|${event.receivedAt}|${event.amount}`).digest("hex"); }
function canonicalEvent(event) { return [event.deviceId, event.notificationKey, event.sourcePackage, event.receivedAt, event.amount, event.senderName || "", event.nonce].join("|"); }
function verifySignature(publicKeySpki, message, signature) { try { const key = crypto.createPublicKey({ key: Buffer.from(publicKeySpki, "base64"), format: "der", type: "spki" }); return crypto.verify("sha256", Buffer.from(message, "utf8"), key, Buffer.from(signature, "base64")); } catch { return false; } }
function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""), "utf8"), b = Buffer.from(String(right || ""), "utf8");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
function signedPayload(secret, timestamp, body) { return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"); }
function sha256(value) { return crypto.createHash("sha256").update(String(value), "utf8").digest("hex"); }
function isPrivateAddress(address) {
  const ip = net.isIP(address);
  if (!ip) return true;
  if (ip === 6) {
    const normalized = address.toLowerCase();
    if (normalized === "::" || normalized === "::1" || normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("2001:db8:")) return true;
    if (normalized.startsWith("::ffff:")) return isPrivateAddress(normalized.slice(7));
    return false;
  }
  const [a, b] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0) || a >= 224;
}
function safeHttpsUrl(value, field) {
  let url;
  try { url = new URL(String(value || "")); } catch { throw new HttpsError("invalid-argument", `${field} 주소가 올바르지 않습니다.`); }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || host === "localhost" || host === "metadata.google.internal" || host.endsWith(".localhost") || net.isIP(host) && isPrivateAddress(host)) {
    throw new HttpsError("invalid-argument", `${field}에는 공용 HTTPS 주소만 사용할 수 있습니다.`);
  }
  return url.toString();
}
function callbackRetryDelayMs(attempts) {
  return Math.min(CALLBACK_RETRY_MAX_DELAY_MS, 60 * 1000 * (2 ** Math.min(Math.max(attempts - 1, 0), 6)));
}
async function safeRtdbLog(path, value) {
  try {
    await rtdb.ref(path).set(await withAuditDetails(db,value));
  } catch (error) {
    // RTDB 로그는 운영 감사에 유용하지만, Firestore 거래가 성공한 뒤 이를 이유로
    // 사용자에게 실패 응답을 반환하면 재시도 혼란과 중복 작업을 유발한다.
    logger.error("operational log write failed", { path, error: String(error.message || error) });
  }
}
async function safeRtdbUpdate(path, value) {
  try {
    const details = await withAuditDetails(db,value);
    // Keep the original requester on reversal logs while recording the responder.
    if (!details.userUid) { delete details.userUid; delete details.userName; }
    await rtdb.ref(path).update(details);
  } catch (error) {
    logger.error("operational log update failed", { path, error: String(error.message || error) });
  }
}
async function safeOutboundHttpsUrl(value, field) {
  const url = new URL(safeHttpsUrl(value, field));
  let records;
  try { records = await dns.lookup(url.hostname, { all: true, verbatim: true }); }
  catch { throw new HttpsError("invalid-argument", `${field}의 DNS 주소를 확인할 수 없습니다.`); }
  if (!records.length || records.some((record) => isPrivateAddress(record.address))) throw new HttpsError("invalid-argument", `${field}에는 공용 HTTPS 주소만 사용할 수 있습니다.`);
  return url.toString();
}
function externalCallbackSecret(merchantId) { return crypto.createHmac("sha256", reservationPaymentSecret.value()).update(`external-callback:${merchantId}`).digest("base64url"); }
function requireExternalApiKey(req, merchant) {
  const supplied = String(req.get("x-bank-api-key") || "");
  if (!supplied || !merchant.apiKeyHash || !safeEqual(sha256(supplied), merchant.apiKeyHash)) throw new HttpsError("permission-denied", "외부 상점 API 키를 확인하지 못했습니다.");
}
function externalCallbackPayload(checkout, transactionId) {
  return JSON.stringify({ checkoutId: checkout.id, externalOrderId: checkout.externalOrderId, bankTransactionId: transactionId, amount: checkout.amount, status: "paid", paidAt: Date.now() });
}
async function postExternalCallback(checkout, transactionId) {
  const callbackUrl = await safeOutboundHttpsUrl(checkout.callbackUrl, "결제 완료 콜백");
  const payload = externalCallbackPayload(checkout, transactionId);
  const timestamp = String(Date.now());
  const response = await fetch(callbackUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-bank-timestamp": timestamp, "x-bank-signature": signedPayload(externalCallbackSecret(checkout.merchantId), timestamp, payload) },
    body: payload,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`external callback failed: ${response.status}`);
}
function parseReservationRequest(req) {
  if (req.method !== "POST") throw new HttpsError("invalid-argument", "POST 요청만 허용됩니다.");
  const timestamp = String(req.get("x-reservation-timestamp") || "");
  const signature = String(req.get("x-reservation-signature") || "");
  const timestampNumber = Number(timestamp);
  if (!Number.isSafeInteger(timestampNumber) || Math.abs(Date.now() - timestampNumber) > 5 * 60 * 1000) throw new HttpsError("permission-denied", "만료된 예약 결제 요청입니다.");
  const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
  const expected = signedPayload(reservationPaymentSecret.value(), timestamp, rawBody);
  if (!safeEqual(signature, expected)) throw new HttpsError("permission-denied", "예약 결제 서명을 확인하지 못했습니다.");
  return req.body || {};
}
async function postReservationCallback(checkout, transactionId) {
  const payload = JSON.stringify({ checkoutId: checkout.id, reservationId: checkout.reservationId, reservationNo: checkout.reservationNo, bankTransactionId: transactionId, amount: checkout.amount, status: "paid", paidAt: Date.now() });
  const timestamp = String(Date.now());
  const response = await fetch(RESERVATION_CALLBACK_URL, { method: "POST", headers: { "content-type": "application/json", "x-reservation-timestamp": timestamp, "x-reservation-signature": signedPayload(reservationPaymentSecret.value(), timestamp, payload) }, body: payload, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`reservation callback failed: ${response.status}`);
}
async function claimCallbackDelivery(checkoutRef) {
  const leaseId = crypto.randomUUID();
  const claimed = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(checkoutRef);
    if (!snapshot.exists) return null;
    const checkout = snapshot.data();
    const leaseUntil = checkout.callbackLeaseUntil?.toMillis?.() || 0;
    if (checkout.status !== "paid" || checkout.callbackState === "delivered" || (checkout.callbackState === "delivering" && leaseUntil > Date.now())) return null;
    tx.update(checkoutRef, {
      callbackState: "delivering",
      callbackLeaseId: leaseId,
      callbackLeaseUntil: Timestamp.fromMillis(Date.now() + CALLBACK_LEASE_MS),
      callbackAttempts: Number(checkout.callbackAttempts || 0) + 1,
      callbackLastAttemptAt: FieldValue.serverTimestamp(),
    });
    return { checkout: { id: snapshot.id, ...checkout }, leaseId };
  });
  return claimed;
}
async function completeCallbackDelivery(checkoutRef, leaseId) {
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(checkoutRef);
    if (!snapshot.exists || snapshot.data().callbackLeaseId !== leaseId || snapshot.data().callbackState !== "delivering") return false;
    tx.update(checkoutRef, { callbackState: "delivered", callbackDeliveredAt: FieldValue.serverTimestamp(), callbackError: FieldValue.delete(), callbackLeaseId: FieldValue.delete(), callbackLeaseUntil: FieldValue.delete() });
    return true;
  });
}
async function failCallbackDelivery(checkoutRef, leaseId, error) {
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(checkoutRef);
    if (!snapshot.exists || snapshot.data().callbackLeaseId !== leaseId || snapshot.data().callbackState !== "delivering") return false;
    const checkout = snapshot.data();
    tx.update(checkoutRef, {
      callbackState: "failed",
      callbackError: String(error.message || error).slice(0, 300),
      callbackNextRetryAt: Timestamp.fromMillis(Date.now() + callbackRetryDelayMs(Number(checkout.callbackAttempts || 1))),
      callbackLeaseId: FieldValue.delete(),
      callbackLeaseUntil: FieldValue.delete(),
    });
    return true;
  });
}
async function deliverReservationCallback(checkoutRef) {
  const claimed = await claimCallbackDelivery(checkoutRef);
  if (!claimed) return false;
  const { checkout, leaseId } = claimed;
  try {
    await postReservationCallback(checkout, checkout.transactionId);
    return await completeCallbackDelivery(checkoutRef, leaseId);
  } catch (error) {
    await failCallbackDelivery(checkoutRef, leaseId, error);
    logger.error("reservation payment callback failed", { checkoutId: checkout.id, transactionId: checkout.transactionId, error: String(error.message || error) });
    return false;
  }
}
async function deliverExternalCallback(checkoutRef) {
  const claimed = await claimCallbackDelivery(checkoutRef);
  if (!claimed) return false;
  const { checkout, leaseId } = claimed;
  try {
    await postExternalCallback(checkout, checkout.transactionId);
    return await completeCallbackDelivery(checkoutRef, leaseId);
  } catch (error) {
    await failCallbackDelivery(checkoutRef, leaseId, error);
    logger.error("external payment callback failed", { checkoutId: checkout.id, transactionId: checkout.transactionId, error: String(error.message || error) });
    return false;
  }
}

// 학생 식별번호는 Admin SDK 트랜잭션에서만 등록한다. 레지스트리와 기존 사용자
// 조회를 함께 확인해 동시 가입과 과거 계정 모두에서 중복 학번을 막는다.
export const provisionUserProfile = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  requireSignedIn(request);
  if (request.data?.bootstrapRoot === true) {
    const {uid, token} = request.auth;
    if (token.email !== ROOT_ADMIN_EMAIL || token.email_verified !== true)
      throw new HttpsError('permission-denied', '관리자 계정이 아닙니다.');
    return db.runTransaction(async tx => {
      const current = await profileRef(db, uid, tx);
      if ((await tx.get(current)).exists) return {state:'existing'};
      const profile = {uid, role:'admin1', studentId:'ADMIN', status:'active', balance:0,
        name:token.name || '최상위 관리자', createdAt:FieldValue.serverTimestamp(), updatedAt:FieldValue.serverTimestamp()};
      const id = profileId(uid, profile);
      tx.create(db.collection('users').doc(id), profile);
      tx.set(routeRef(db, uid), {profileId:id});
      return {state:'created'};
    });
  }
  const name = profileName(request.data?.name);
  const isTeacher = request.data?.isTeacher === true;
  const studentId = isTeacher ? "" : profileStudentId(request.data?.studentId);
  if (request.data?.termsAccepted !== true || request.data?.privacyAccepted !== true) {
    throw new HttpsError("failed-precondition", "이용약관과 개인정보 수집·이용에 동의해야 합니다.");
  }

  const result = await db.runTransaction(async (tx) => {
    const uid = request.auth.uid;
    const existingRef = await profileRef(db, uid, tx);
    const userRef = db.collection("users").doc(profileId(uid, {studentId, isTeacher}));
    if ((await tx.get(existingRef)).exists) return { state: "existing" };
    if (!isTeacher) {
      const registry = db.doc(`users/_directory/studentIds/${studentId}`);
      const [registered, legacy] = await Promise.all([
        tx.get(registry),
        tx.get(db.collection("users").where("studentId", "==", studentId).limit(1)),
      ]);
      if ((registered.exists && registered.get("uid") !== request.auth.uid) || !legacy.empty) {
        throw new HttpsError("already-exists", "이미 등록된 학번입니다. 다른 학번을 입력해 주세요.");
      }
      if (!registered.exists) tx.create(registry, {uid: request.auth.uid, createdAt: FieldValue.serverTimestamp()});
    }
    tx.set(routeRef(db, uid), {profileId:userRef.id});
    tx.create(userRef, {
      uid, name,
      studentId,
      isTeacher,
      role: isTeacher ? "teacher" : "member",
      status: "active",
      balance: 0,
      termsAcceptedAt: FieldValue.serverTimestamp(),
      privacyAcceptedAt: FieldValue.serverTimestamp(),
      consentVersion: "2026-12-03",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { state: "created" };
  });
  return { ...result, studentId };
});

// 회원 탈퇴는 프로필과 학번 레지스트리를 함께 삭제해 재가입 시 정상적으로 검증한다.
export const deleteOwnProfile = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);

  const uid = request.auth.uid;
  const authTime = request.auth.token.auth_time;
  if (!Number.isInteger(authTime) || Date.now()/1000 - authTime > 300) {
    throw new HttpsError('failed-precondition','탈퇴하려면 다시 본인 인증을 진행해 주세요.');
  }
  const attempt = await db.runTransaction(async tx => {
    const userRef = await profileRef(db, uid, tx);
    const user = (await tx.get(userRef)).data();
    if (!user) return null;
    if (user.systemMerchant || normalizeRole(user.role) === 'shop') throw new HttpsError('permission-denied','정산 계정은 탈퇴할 수 없습니다.');
    if (isProtectedAccount('',uid,user) || user.status !== 'active') throw new HttpsError('failed-precondition','이 계정은 탈퇴할 수 없습니다.');
    const id = user.withdrawalId || crypto.randomUUID();
    if (!user.withdrawalId) {
      tx.update(userRef,{withdrawalId:id});
      tx.set(db.doc('reservation/council/bankAccess/'+uid),{withdrawalCheck:id},{merge:true});
    }
    return {id, studentId:user.studentId, name:user.name};
  });
  if (!attempt) return {state:'already_deleted'};
  try {
    await cancelWithdrawalReservations(db,uid,attempt);
    return await db.runTransaction(async tx => {
      const userRef = await profileRef(db, uid, tx);
      const [profile,orders,reversals,bookings,devices,councilTickets] = await Promise.all([
        tx.get(userRef),
        tx.get(db.collection('bank/topup/topUpOrders').where('uid','==',uid).where('status','==','pending').limit(1)),
        tx.get(db.collection('bank/ledger/cancellationRequests').where('participantUids','array-contains',uid).where('status','in',['awaiting_consent','processing'])),
        tx.get(db.collectionGroup('tickets').where('uid','==',uid)),
        tx.get(db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid)),
        tx.get(db.collection('reservation/council/tickets').where('customerUid','==',uid))
      ]);
      if (!profile.exists) return {state:'already_deleted'};
      const missed = await planMissedRefunds(tx, db, uid);
      if (profile.get('withdrawalId') !== attempt.id || profile.get('status') !== 'active' ||
          !orders.empty || reversals.docs.some(job=>!missed.jobs.has(job.id))) throw new HttpsError('failed-precondition','잔액과 처리 중인 거래·충전 요청을 확인해 주세요.');
      if (bookings.docs.some(d=>[...classStates,'held'].includes(d.get('status')))) throw new HttpsError('failed-precondition','부스 대기표를 먼저 완료하거나 취소해 주세요.');
      const studentId = String(profile.get('studentId') || '');
      const registry = /^\d{1,10}$/.test(studentId) ? await tx.get(db.doc('users/_directory/studentIds/'+studentId)) : null;
      if (!Number.isSafeInteger(profile.get('balance')) || profile.get('balance') < 0) throw new HttpsError('failed-precondition','잔액 확인이 필요합니다.');
      const balance = profile.get('balance') + missed.total;
      if (!Number.isSafeInteger(balance) || balance<0) throw new HttpsError('failed-precondition','잔액 확인이 필요합니다.');
      if (balance>0) {
        if (request.data?.forfeitBalance !== true || request.data?.confirmedBalance !== balance) {
          throw new HttpsError('failed-precondition','예약 취소·환불 후 남은 포인트의 포기 여부를 확인하세요.',{balance});
        }
        tx.create(db.collection('bank/ledger/transactions').doc(),{type:'balance_forfeiture',uid,amount:-balance,
          participantUids:[uid],processedBy:uid,memo:'회원 탈퇴 시 잔액 포기 동의',createdAt:FieldValue.serverTimestamp()});
      }
      missed.apply(studentId);
      for (const row of [...bookings.docs, ...councilTickets.docs]) {
        const field = row.get('currentStatus') ? 'currentStatus' : 'status';
        if (row.get(field) === 'no_show') {
          tx.update(row.ref,{[field]:'cancelled',cancelMemo:'회원 탈퇴',undo:FieldValue.delete(),
            undoState:FieldValue.delete(),handledBy:uid,updatedAt:FieldValue.serverTimestamp()});
        }
      }
      if (registry?.get('uid') === uid) tx.delete(registry.ref);
      for (const device of devices.docs) tx.delete(device.ref);
      tx.delete(db.doc('reservation/_alerts/waitAlertSettings/'+uid));
      tx.delete(routeRef(db, uid));
      tx.delete(userRef);
      return {state:'deleted'};
    });
  } catch (error) {
    await db.runTransaction(async tx=>{
      const userRef = await profileRef(db, uid, tx);
      if ((await tx.get(userRef)).get('withdrawalId') === attempt.id) tx.update(userRef,{withdrawalId:FieldValue.delete()});
    });
    throw error;
  }
});

// 사용자는 요청만 만들 수 있고, 실제 이름·학번 변경은 1급 관리자의 승인 트랜잭션에서만 수행한다.
export const requestProfileChange = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const requestedName = profileName(request.data?.name);

  const requestRef = db.doc(`users/_directory/profileChangeRequests/${request.auth.uid}`);
  const result = await db.runTransaction(async (tx) => {
    const userRef = await profileRef(db, request.auth.uid, tx);
    const [userSnap, changeSnap] = await Promise.all([tx.get(userRef), tx.get(requestRef)]);
    if (!userSnap.exists || userSnap.data().status !== "active") throw new HttpsError("permission-denied", "사용할 수 없는 계정입니다.");
    if (changeSnap.exists && changeSnap.data().status === "pending") {
      throw new HttpsError("already-exists", "이미 처리 대기 중인 정보 수정 요청이 있습니다.");
    }
    const current = userSnap.data();
    const requestedStudentId = current.isTeacher ? current.studentId || "" : profileStudentId(request.data?.studentId);
    if (current.name === requestedName && current.studentId === requestedStudentId) {
      throw new HttpsError("failed-precondition", "변경할 이름 또는 학번을 입력해 주세요.");
    }
    tx.set(requestRef, {
      uid: request.auth.uid,
      currentName: String(current.name || ""),
      currentStudentId: String(current.studentId || ""),
      requestedName,
      requestedStudentId,
      status: "pending",
      requestedAt: FieldValue.serverTimestamp(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionReason: null,
    });
    return { state: "pending" };
  });
  return result;
});

export const listProfileChangeRequests = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, ["admin1"]);
  const snapshot = await db.collection("users/_directory/profileChangeRequests").where("status", "==", "pending").limit(100).get();
  const requests = snapshot.docs.map((item) => {
    const data = item.data();
    return {
      id: item.id,
      uid: String(data.uid || item.id),
      currentName: String(data.currentName || ""),
      currentStudentId: String(data.currentStudentId || ""),
      requestedName: String(data.requestedName || ""),
      requestedStudentId: String(data.requestedStudentId || ""),
      requestedAt: data.requestedAt?.toMillis?.() || null,
    };
  }).sort((a, b) => (a.requestedAt || 0) - (b.requestedAt || 0));
  return { requests };
});

export const reviewProfileChangeRequest = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1"]);
  const uid = String(request.data?.uid || "").trim();
  const approve = request.data?.approve === true;
  if (!uid || uid.length > 160) throw new HttpsError("invalid-argument", "정보 수정 요청을 찾을 수 없습니다.");
  const requestRef = db.doc(`users/_directory/profileChangeRequests/${uid}`);

  const result = await db.runTransaction(async (tx) => {
    const userRef = await profileRef(db, uid, tx);
    const [changeSnap, userSnap] = await Promise.all([tx.get(requestRef), tx.get(userRef)]);
    if (!changeSnap.exists || changeSnap.data().status !== "pending") throw new HttpsError("failed-precondition", "이미 처리되었거나 존재하지 않는 요청입니다.");
    const change = changeSnap.data();
    if (!approve) {
      tx.update(requestRef, { status: "rejected", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: "관리자 반려" });
      return { state: "rejected" };
    }
    if (!userSnap.exists || userSnap.data().status !== "active") {
      tx.update(requestRef, { status: "rejected", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: "대상 계정을 사용할 수 없음" });
      return { state: "rejected", reason: "target_unavailable" };
    }
    const requestedName = profileName(change.requestedName);
    if (userSnap.get("isTeacher")) {
      tx.update(userRef, {name: requestedName, updatedAt: FieldValue.serverTimestamp()});
      tx.update(requestRef, {status: "approved", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: null});
      return { state: "approved" };
    }
    const requestedStudentId = profileStudentId(change.requestedStudentId);
    const currentStudentId = String(userSnap.data().studentId || "");
    const changingStudentId = currentStudentId !== requestedStudentId;
    const newStudentIdRef = db.doc(`users/_directory/studentIds/${requestedStudentId}`);
    const oldStudentIdRef = /^\d{1,10}$/.test(currentStudentId) ? db.doc(`users/_directory/studentIds/${currentStudentId}`) : null;
    const existingStudentQuery = db.collection("users").where("studentId", "==", requestedStudentId).limit(2);
    const [newIdSnap, oldIdSnap, existingStudents] = await Promise.all([
      tx.get(newStudentIdRef),
      oldStudentIdRef ? tx.get(oldStudentIdRef) : Promise.resolve(null),
      tx.get(existingStudentQuery),
    ]);
    const hasOtherOwner = existingStudents.docs.some(item => (item.get("uid") || item.id) !== uid);
    const registryOwnedElsewhere = newIdSnap.exists && newIdSnap.data().uid !== uid;
    if (hasOtherOwner || registryOwnedElsewhere) {
      tx.update(requestRef, { status: "rejected", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: "요청 학번이 이미 사용 중" });
      return { state: "rejected", reason: "student_id_taken" };
    }
    relocateProfile(tx, db, uid, userSnap, { name: requestedName, studentId: requestedStudentId, updatedAt: FieldValue.serverTimestamp() });
    if (changingStudentId && oldStudentIdRef && oldIdSnap?.exists && oldIdSnap.data().uid === uid) tx.delete(oldStudentIdRef);
    if (!newIdSnap.exists) tx.create(newStudentIdRef, { uid, createdAt: FieldValue.serverTimestamp() });
    tx.update(requestRef, { status: "approved", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: null });
    return { state: "approved" };
  });
  return result;
});

// 권한·정지 변경은 브라우저의 직접 Firestore 쓰기가 아니라 서버 트랜잭션과
// 감사 로그를 거치게 한다. 이력에는 민감한 계정 정보가 아닌 변경 전후 값만 남긴다.
async function syncReservationAccess(uid) {
  const reservation = getFirestore();
  const ref = reservation.doc(`reservation/council/bankAccess/${uid}`);
  await reservation.runTransaction(async tx => {
    const previous = await tx.get(ref);
    const bank = await readProfile(db, uid, tx);
    const allowed = bank.data()?.status === "active" && normalizeRole(bank.data()?.role) === "admin1";
    if (previous.data()?.unifiedAdmin !== allowed) tx.set(ref, { unifiedAdmin: allowed }, { merge: true });
  });
}

export const syncReservationBankStatus = onDocumentWritten({
  region: REGION, document: "users/{uid}", retry: true,
}, async event => {
  if (event.data.before.data()?.status !== event.data.after.data()?.status || event.data.before.data()?.role !== event.data.after.data()?.role) {
    await syncReservationAccess(event.data.after.get("uid") || event.data.before.get("uid") || event.params.uid);
  }
});

export const updateUserAccess = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1", "admin"]);
  const uid = String(request.data?.uid || "").trim();
  const requestedRole = String(request.data?.role || "").trim();
  const role = requestedRole === "class_rep" ? "booth_rep" : requestedRole;
  const status = String(request.data?.status || "").trim();
  if (!uid || uid.length > 160 || uid === request.auth.uid) throw new HttpsError("invalid-argument", "다른 사용자 계정만 변경할 수 있습니다.");
  if (!["member", "teacher", "booth_rep", "field_admin", "admin3", "admin1", "deposit_checker"].includes(role) || !["active", "suspended"].includes(status)) {
    throw new HttpsError("invalid-argument", "변경할 권한 또는 상태가 올바르지 않습니다.");
  }

  await db.runTransaction(async (tx) => {
    const userRef = await profileRef(db, uid, tx);
    const target = await tx.get(userRef);
    if (!target.exists || isProtectedAccount(request.auth.uid, uid, target.data())) {
      throw new HttpsError("permission-denied", "이 계정의 권한은 변경할 수 없습니다.");
    }
    const before = { role: normalizeRole(target.data().role || "member"), status: String(target.data().status || "active") };
    if (before.role === "shop") {
      throw new HttpsError("invalid-argument", "기존 상점은 먼저 원래 부스의 정산 계정으로 연결하세요.");
    }
    if (before.role !== role && [before.role, role].includes("booth_rep")) {
      const assignments = await tx.get(db.collection("info/booths/items").where("managerUids", "array-contains", uid));
      for (const booth of assignments.docs) {
        tx.update(booth.ref, { managerUids: FieldValue.arrayRemove(uid), updatedAt: FieldValue.serverTimestamp() });
      }
    }
    relocateProfile(tx, db, uid, target, { role, status, adminChangeAt:FieldValue.serverTimestamp(), updatedBy:request.auth.uid, ...(before.role !== role || status !== "active" ? { workBooth: FieldValue.delete(), boothSession: FieldValue.delete() } : {}), updatedAt: FieldValue.serverTimestamp() });
  });
  await syncReservationAccess(uid);
  return { ok: true, uid, role, status };
});

function normalizeOperationalConfig(input) {
  const source = input || {};
  const festivalName = String(source.festivalName || "").trim();
  const announcement = String(source.announcement || "").trim();
  const bankAccountLabel = String(source.bankAccountLabel || "").trim();
  const bankAccountNumber = String(source.bankAccountNumber || "").replace(/\s/g, "");
  const integer = (value, field, min, max) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new HttpsError("invalid-argument", `${field} 설정값이 올바르지 않습니다.`);
    return parsed;
  };
  if (!festivalName || festivalName.length > 60 || announcement.length > 300 || bankAccountLabel.length > 60 || bankAccountNumber.length > 32) {
    throw new HttpsError("invalid-argument", "운영 설정의 글자 수가 올바르지 않습니다.");
  }
  const minPayment = integer(source.minPayment, "최소 결제 금액", 1, 1000000);
  const maxPayment = integer(source.maxPayment, "최대 결제 금액", minPayment, 1000000);
  return {
    festivalName, announcement, bankAccountLabel, bankAccountNumber, minPayment, maxPayment,
    maxTopupAmount: integer(source.maxTopupAmount, "최대 충전 금액", 1, 100000),
    qrExpirySeconds: integer(source.qrExpirySeconds, "QR 유효 시간", 60, 300),
    topupOrderExpirySeconds: ORDER_TTL_MS / 1000,
    systemOpen: source.systemOpen === true, paymentsEnabled: source.paymentsEnabled === true,
    topupEnabled: source.topupEnabled === true, autoTopupEnabled: source.autoTopupEnabled === true,
    refundEnabled: source.refundEnabled === true, forcePaymentPassword: source.forcePaymentPassword === true,
  };
}
export const saveOperationalConfig = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1", "admin"]);
  const next = normalizeOperationalConfig(request.data?.config);
  const configRef = db.doc("info/site");
  await db.runTransaction(async (tx) => {
    tx.set(configRef, { ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid }, { merge: true });
  });
  return { ok: true };
});

// Only first-level administrators may see the reservation-system merchant's settlement figures.
export const getStudentCouncilSummary = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, ["admin1"]);
  const merchantRef = db.doc(`users/${RESERVATION_MERCHANT_UID}`);
  const payments = db.collection("bank/ledger/transactions").where("type", "==", "reservation_payment");
  const [merchantSnap, aggregateSnap] = await Promise.all([
    merchantRef.get(),
    payments.aggregate({ total: AggregateField.sum("amount"), count: AggregateField.count() }).get(),
  ]);
  const aggregate = aggregateSnap.data();
  return {
    reservationPaymentTotal: Number(aggregate.total || 0),
    reservationPaymentCount: Number(aggregate.count || 0),
    studentCouncilBalance: Number(merchantSnap.exists ? merchantSnap.data().balance || 0 : 0),
    merchantReady: merchantSnap.exists,
  };
});

// This endpoint is server-to-server only. A reservation is never trusted merely because a browser supplied an amount.
export const createReservationCheckout = onRequest({ region: REGION, secrets: [reservationPaymentSecret], cors: false }, async (req, res) => {
  try {
    const input = parseReservationRequest(req);
    const reservationId = String(input.reservationId || "").trim(), reservationNo = String(input.reservationNo || "").trim();
    const amount = positiveInteger(input.amount, "결제 금액"), menuName = String(input.menuName || "").trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{8,160}$/.test(reservationId) || !/^R-\d{4,}$/.test(reservationNo) || !menuName) throw new HttpsError("invalid-argument", "예약 결제 정보가 올바르지 않습니다.");
    const checkoutRef = db.doc(`bank/checkout/reservationCheckouts/${reservationId}`), merchantRef = db.doc(`users/${RESERVATION_MERCHANT_UID}`);
    const checkout = await db.runTransaction(async (tx) => {
      const [existing, merchantSnap, ticketSnap] = await tx.getAll(checkoutRef, merchantRef, db.doc(`reservation/council/tickets/${reservationId}`));
      const ticket = ticketSnap.data();
      if (!ticket?.customerUid || ticket.currentStatus !== "payment_pending" || ticket.menuPrice !== amount || ticket.reservationNo !== reservationNo) {
        throw new HttpsError("failed-precondition", "결제 가능한 예약을 확인해 주세요.");
      }
      if (existing.exists) {
        const data = existing.data();
        if (data.amount !== amount || data.reservationNo !== reservationNo) throw new HttpsError("already-exists", "기존 예약 결제 요청과 일치하지 않습니다.");
        if (data.status !== "pending" || data.expiresAt?.toMillis?.() <= Date.now()) {
          throw new HttpsError("failed-precondition", "예약 결제 시간이 만료되었거나 이미 결제되었습니다.");
        }
        if (!data.bookingUid) tx.update(checkoutRef, { bookingUid:ticket.customerUid });
        return { id: existing.id, ...data };
      }
      // 기존 예약 결제 상점의 누적 잔액은 절대 초기화하지 않는다.
      if (!merchantSnap.exists) {
        tx.create(merchantRef, { name: "복성고 학생회 부스", studentId: "SYSTEM", role: "settlement", status: "active", balance: 0, systemMerchant: true, updatedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp() });
      }
      const expiresAt = ticket.createdAt.toMillis() + RESERVATION_CHECKOUT_TTL_MS;
      if (expiresAt <= Date.now()) throw new HttpsError("failed-precondition", "예약 결제 시간이 만료되었습니다.");
      const data = { bookingUid:ticket.customerUid, reservationId, reservationNo, amount, menuName, merchantUid: RESERVATION_MERCHANT_UID, status: "pending", createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(expiresAt), callbackState: "pending" };
      tx.create(checkoutRef, data);
      return { id: checkoutRef.id, ...data };
    });
    res.status(200).json({ checkoutId: checkout.id, paymentUrl: `https://bokseong.github.io/bank/payment.html?checkout=${encodeURIComponent(checkout.id)}` });
  } catch (error) {
    logger.warn("reservation checkout rejected", { message: error.message });
    res.status(error instanceof HttpsError && error.code === "permission-denied" ? 403 : 400).json({ error: error.message || "예약 결제 요청을 처리할 수 없습니다." });
  }
});

export const getReservationCheckout = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "결제 요청을 찾을 수 없습니다.");
  const snapshot = await db.doc(`bank/checkout/reservationCheckouts/${checkoutId}`).get();
  if (!snapshot.exists) throw new HttpsError("not-found", "결제 요청을 찾을 수 없습니다.");
  const item = snapshot.data();
  if (item.bookingUid && item.bookingUid !== request.auth.uid) throw new HttpsError("permission-denied","본인 예약만 결제할 수 있습니다.");
  if (item.status === "pending" && item.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "결제 시간이 만료되었습니다. 예약 페이지에서 다시 시도해 주세요.");
  return { checkout: { id: snapshot.id, reservationNo: item.reservationNo, menuName: item.menuName, amount: item.amount, status: item.status, expiresAt: item.expiresAt?.toMillis?.() || null } };
});

export const extendReservationPayment = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const {id, council, expiresAt: expectedExpiry} = request.data || {};
  if (typeof id !== "string" || !/^[\w-]{8,160}$/.test(id) || typeof council !== "boolean" || !Number.isSafeInteger(expectedExpiry)) {
    throw new HttpsError("invalid-argument", "예약 결제 정보를 확인해 주세요.");
  }
  const ref = db.doc(`bank/checkout/${council ? "reservationCheckouts" : "orders"}/${id}`);
  return db.runTransaction(async tx => {
    const order = (await tx.get(ref)).data();
    if (!order || (!council && order.source !== "boothReservation")) {
      throw new HttpsError("not-found", "연장할 예약 결제를 찾을 수 없습니다.");
    }
    const currentExpiry = order.expiresAt?.toMillis?.();
    if (order.status !== "pending" || !(currentExpiry > Date.now())) {
      throw new HttpsError("failed-precondition", "결제 시간이 만료되었거나 이미 처리되었습니다.");
    }
    const ticket = council ? (await tx.get(db.doc(`reservation/council/tickets/${id}`))).data() : null;
    if ((council ? ticket?.customerUid : order.bookingUid) !== request.auth.uid) {
      throw new HttpsError("permission-denied", "본인 예약만 연장할 수 있습니다.");
    }
    if (council && ticket.currentStatus !== "payment_pending") {
      throw new HttpsError("failed-precondition", "이미 처리된 예약입니다.");
    }
    if (currentExpiry !== expectedExpiry) return {expiresAt:currentExpiry};
    const expiresAt = currentExpiry + 60_000;
    if (!council) {
      const guard = db.doc(`reservation/${order.festivalBoothId}/bookingLimits/${request.auth.uid}`);
      const limits = (await tx.get(guard)).data();
      const pending = limits?.pending || [];
      tx.set(guard, {pending:[...pending.filter(entry=>entry.id !== id && entry.until > Date.now()), {id,until:expiresAt}]}, {merge:true});
    }
    tx.update(ref, {expiresAt:Timestamp.fromMillis(expiresAt)});
    return {expiresAt};
  });
});

function councilPauseActive(settings, key) {
  const pause = settings?.pauses?.[key];
  if (!pause) return false;
  const until = pause.until?.toMillis?.() ?? (typeof pause.until === 'number' ? pause.until : Date.parse(pause.until));
  return !Number.isFinite(until) || until > Date.now();
}

export const payReservationCheckout = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, secrets: [reservationPaymentSecret] }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "결제 요청을 찾을 수 없습니다.");
  const checkoutRef = db.doc(`bank/checkout/reservationCheckouts/${checkoutId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const [checkoutSnap, payerSnap, merchantSnap, configSnap] = await Promise.all([tx.get(checkoutRef), readProfile(db, request.auth.uid, tx), tx.get(db.doc(`users/${RESERVATION_MERCHANT_UID}`)), tx.get(db.doc("info/site"))]);
    if (payerSnap.get('withdrawalId') || !paymentRoles.includes(normalizeRole(payerSnap.data()?.role)) || hasBoothSession(payerSnap.data(), request.auth)) throw new HttpsError("permission-denied", "일반 모드에서 결제하세요.");
    if (!checkoutSnap.exists) throw new HttpsError("not-found", "결제 요청을 찾을 수 없습니다.");
    const checkout = checkoutSnap.data(), config = configSnap.exists ? configSnap.data() : {};
    if (checkout.status === "paid") {
      if (checkout.payerUid !== request.auth.uid) throw new HttpsError("already-exists", "이미 다른 사용자가 결제한 주문입니다.");
      return { alreadyPaid: true, transactionId: checkout.transactionId, checkout: { id: checkoutSnap.id, ...checkout } };
    }
    const ticket = (await tx.get(db.doc(`reservation/council/tickets/${checkoutId}`))).data();
    const settings = (await tx.get(db.doc('reservation/council/settings/event'))).data();
    const menuIds = (ticket?.items || [{menuId:ticket?.menuId}]).map(item => item.menuId);
    if (settings?.acceptingReservations === false ||
        ['all', ...menuIds].some(key => councilPauseActive(settings, key))) {
      throw new HttpsError('failed-precondition','판매가 중지된 메뉴는 결제할 수 없습니다.');
    }
    if ((checkout.bookingUid || ticket?.customerUid) !== request.auth.uid) throw new HttpsError("permission-denied","본인 예약만 결제할 수 있습니다.");
    if (ticket?.currentStatus !== "payment_pending" || ticket.paymentCheckoutId !== checkoutId) throw new HttpsError("failed-precondition","결제 가능한 예약을 확인해 주세요.");
    if (checkout.status !== "pending" || checkout.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "결제 요청이 만료되었거나 사용할 수 없습니다.");
    if (config.systemOpen === false || config.paymentsEnabled === false) throw new HttpsError("failed-precondition", "현재 결제가 중지되어 있습니다.");
    if (!payerSnap.exists || payerSnap.data().status !== "active" || Number(payerSnap.data().balance || 0) < checkout.amount) throw new HttpsError("failed-precondition", "포인트 잔액이 부족합니다.");
    if (!merchantSnap.exists || merchantSnap.data().status !== "active") throw new HttpsError("failed-precondition", "예약 결제 계정을 준비하지 못했습니다.");
    tx.update(payerSnap.ref, { balance: Number(payerSnap.data().balance || 0) - checkout.amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(merchantSnap.ref, { balance: Number(merchantSnap.data().balance || 0) + checkout.amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(checkoutRef, { status: "paid", payerUid: request.auth.uid, transactionId: transactionRef.id, paidAt: FieldValue.serverTimestamp(), callbackState: "pending", callbackLastAttemptAt: FieldValue.serverTimestamp(), callbackNextRetryAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { type: "reservation_payment", payerUid: request.auth.uid, boothUid: RESERVATION_MERCHANT_UID, boothName: "복성고 학생회 부스", amount: checkout.amount, memo: `${checkout.menuName} 예약 결제`.slice(0, 120), reservationId: checkout.reservationId, checkoutId: checkoutRef.id, participantUids: [request.auth.uid, RESERVATION_MERCHANT_UID], createdAt: FieldValue.serverTimestamp() });
    return { alreadyPaid: false, transactionId: transactionRef.id, checkout: { id: checkoutSnap.id, ...checkout } };
  });
  if (!result.alreadyPaid) await deliverReservationCallback(checkoutRef);
  return { ok: true, alreadyPaid: result.alreadyPaid, returnUrl: `https://bokseong.github.io/bank/reservation/?checkout=${encodeURIComponent(checkoutId)}` };
});

// A completed bank transfer must eventually create its reservation even if the
// cross-project callback had a temporary outage while the customer was paying.
export const retryReservationCallbacks = onSchedule({ region: REGION, schedule: "every 5 minutes", timeZone: "Asia/Seoul", secrets: [reservationPaymentSecret] }, async () => {
  const pending = await db.collection("bank/checkout/reservationCheckouts").where("status", "==", "paid").where("callbackState", "in", ["pending", "failed", "delivering"]).get();
  const due = pending.docs.filter((item) => {
    const data = item.data();
    return data.callbackState === "delivering" ? (data.callbackLeaseUntil?.toMillis?.() || 0) <= Date.now() : (data.callbackNextRetryAt?.toMillis?.() || 0) <= Date.now();
  }).sort((a, b) => (a.data().callbackNextRetryAt?.toMillis?.() || 0) - (b.data().callbackNextRetryAt?.toMillis?.() || 0)).slice(0, 100);
  for (const item of due) {
    await deliverReservationCallback(item.ref);
  }
  logger.info("reservation callback retry completed", { retried: due.length });
});

export const retryExternalCallbacks = onSchedule({ region: REGION, schedule: "every 5 minutes", timeZone: "Asia/Seoul", secrets: [reservationPaymentSecret] }, async () => {
  const pending = await db.collection("bank/checkout/externalCheckouts").where("status", "==", "paid").where("callbackState", "in", ["pending", "failed", "delivering"]).get();
  const due = pending.docs.filter((item) => {
    const data = item.data();
    return data.callbackState === "delivering" ? (data.callbackLeaseUntil?.toMillis?.() || 0) <= Date.now() : (data.callbackNextRetryAt?.toMillis?.() || 0) <= Date.now();
  }).sort((a, b) => (a.data().callbackNextRetryAt?.toMillis?.() || 0) - (b.data().callbackNextRetryAt?.toMillis?.() || 0)).slice(0, 100);
  for (const item of due) {
    await deliverExternalCallback(item.ref);
  }
  logger.info("external callback retry completed", { retried: due.length });
});

// The suffix is credited too, so the real deposit and in-app balance always agree.
export const listPaymentAudit = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  await requireActiveRole(request, ["admin", "admin1"]);
  const before = request.data?.before;
  if (before != null && (typeof before !== "string" || !/^[\w-]{1,160}$/.test(before))) throw new HttpsError("invalid-argument","잘못된 조회 위치입니다.");
  const merged = new Map();
  for (const path of ['paymentLogs','audit/transactions/payments']) {
    let query=rtdb.ref(path).orderByKey();
    if (before) query=query.endBefore(before);
    const snapshot=await query.limitToLast(51).get();
    snapshot.forEach(child=>{merged.set(child.key,child.val());});
  }
  const rows=[...merged.keys()].sort().reverse().map(key=>merged.get(key));
  await recordAuditRead(request.auth.uid,'payments');
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
});

export const listPaymentRecovery = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  await requireActiveRole(request, ["admin1", "admin"]);
  const [refunds, reservationCallbacks, externalCallbacks, recent] = await Promise.all([
    db.collection("bank/ledger/cancellationRequests").where("status", "==", "processing").limit(100).get(),
    db.collection("bank/checkout/reservationCheckouts").where("callbackState", "==", "failed").limit(100).get(),
    db.collection("bank/checkout/externalCheckouts").where("callbackState", "==", "failed").limit(100).get(),
    db.collection("bank/ledger/transactions").orderBy("createdAt", "desc").limit(100).get(),
  ]);
  const rows = (snap, kind) => snap.docs.map(doc => ({ id: doc.id, kind, at: doc.data().createdAt?.toMillis?.() || 0, error: String(doc.data().callbackError || "").slice(0, 300) }));
  const eligible = recent.docs.filter(doc => ["payment", "external_payment", "reservation_payment", "refund", "cancellation"].includes(doc.data().type));
  const checks = await Promise.all(eligible.map(async doc => {
    const snap=await rtdb.ref('audit/transactions/payments/'+doc.id).get();
    return snap.exists() ? snap : rtdb.ref('paymentLogs/'+doc.id).get();
  }));
  await recordAuditRead(request.auth.uid,'payment_recovery');
  const missingLogs = eligible.filter((_, index) => !checks[index].exists()).map(doc => ({ id: doc.id, kind: "audit", at: doc.data().createdAt?.toMillis?.() || 0, error: "" }));
  return { rows: [...rows(refunds, "refund").filter(row => refunds.docs.find(doc => doc.id === row.id)?.data().channel === "reservation"), ...rows(reservationCallbacks, "reservation"), ...rows(externalCallbacks, "external"), ...missingLogs] };
});

export const retryPaymentRecovery = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, secrets: [reservationPaymentSecret] }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1", "admin"]);
  const id = String(request.data?.id || "");
  const kind = request.data?.kind;
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new HttpsError("invalid-argument", "거래 식별자를 확인해 주세요.");
  if (kind === "refund") {
    const ref = db.doc(`bank/ledger/cancellationRequests/${id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().channel !== "reservation" || snap.data().status !== "processing") throw new HttpsError("failed-precondition", "처리 중인 예약 환불이 아닙니다.");
    await finishReservationRefund(ref);
    return { status: (await ref.get()).get("status") };
  }
  if (kind === "reservation" || kind === "external") {
    const ref = db.doc(`bank/checkout/${kind === "reservation" ? "reservationCheckouts" : "externalCheckouts"}/${id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().status !== "paid") throw new HttpsError("failed-precondition", "완료된 결제가 아닙니다.");
    if (kind === "reservation") await deliverReservationCallback(ref); else await deliverExternalCallback(ref);
    return { status: (await ref.get()).get("callbackState") };
  }
  if (kind === "audit") {
    const snap = await db.doc(`bank/ledger/transactions/${id}`).get();
    if (!snap.exists || !["payment", "external_payment", "reservation_payment", "refund", "cancellation"].includes(snap.data().type)) throw new HttpsError("not-found", "결제 거래를 찾을 수 없습니다.");
    await recordPaymentAudit(snap, db, rtdb);
    return { status: "recorded" };
  }
  throw new HttpsError("invalid-argument", "처리 종류를 확인해 주세요.");
});

export const requestReservationRefund = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, secrets: [reservationPaymentSecret] }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const id = request.data?.transactionId;
  if (typeof id !== "string" || !/^[\w-]{8,160}$/.test(id)) throw new HttpsError("invalid-argument", "결제 코드를 확인해 주세요.");
  const job = db.collection("bank/ledger/cancellationRequests").doc(id);
  const result = await db.runTransaction(async tx => {
    const merchant = db.collection("users").doc(RESERVATION_MERCHANT_UID);
    const [sale, existing, shop, config, payer] = await tx.getAll(db.collection("bank/ledger/transactions").doc(id), job, merchant, db.doc("info/site"), await profileRef(db, request.auth.uid, tx));
    const payment = sale.data();
    if (payment?.type !== "reservation_payment" || payment.boothUid !== merchant.id || payment.payerUid !== request.auth.uid) {
      throw new HttpsError("permission-denied", "본인이 결제한 예약만 환불할 수 있습니다.");
    }
    if (existing.exists) return { status: existing.data().status, retry: true };
    await rejectMissedRefund(tx, db, payment);
    if (payer.data()?.status !== "active") throw new HttpsError("failed-precondition", "계정 상태를 확인하세요.");
    if (config.data()?.refundEnabled === false) throw new HttpsError("failed-precondition", "환불이 중지되어 있습니다.");
    const amount = positiveInteger(payment.amount, "예약 결제 금액");
    if (!Number.isSafeInteger(shop.data()?.balance) || shop.data().balance < amount) throw new HttpsError("failed-precondition", "예약 부스의 환불 가능 잔액이 부족합니다.");
    // Hold once, then release to either the payer or the booth after the kitchen decides.
    tx.update(merchant, { balance: FieldValue.increment(-amount) });
    tx.create(job, { transactionId: id, channel: "reservation", kind: "refund", status: "processing",
      requesterUid: payment.payerUid, payerUid: payment.payerUid, shopUid: merchant.id, shopName: payment.boothName,
      reservationId: payment.reservationId, amount, participantUids: payment.participantUids, createdAt: FieldValue.serverTimestamp() });
    return { status: "processing" };
  });
  if (result.retry && result.status === "processing") {
    await finishReservationRefund(job);
    return { status: (await job.get()).get("status") };
  }
  return { status: result.status };
});

export const settleReservationRefund = onDocumentCreated({
  region: REGION, document: "bank/ledger/cancellationRequests/{id}", retry: true, secrets: [reservationPaymentSecret],
}, event => finishReservationRefund(event.data.ref));

async function finishReservationRefund(job) {
  const item = (await job.get()).data();
  if (item?.channel !== "reservation" || item.status !== "processing") return;
  const body = JSON.stringify({ purpose: "refund", reservationId: item.reservationId, originalPaymentId: job.id, amount: item.amount });
  const timestamp = String(Date.now());
  const response = await fetch("https://asia-northeast3-hs-bokseong.cloudfunctions.net/authorizeBankRefund", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000), body,
    headers: { "content-type": "application/json", "x-reservation-timestamp": timestamp,
      "x-reservation-signature": signedPayload(reservationPaymentSecret.value(), timestamp, body) },
  });
  if (!response.ok) throw new Error("Reservation refund service returned " + response.status);
  const { decision, originalPaymentId } = await response.json();
  if (originalPaymentId !== job.id || !["approved", "declined"].includes(decision)) throw new Error("Invalid reservation refund decision");
  await db.runTransaction(async tx => {
    if ((await tx.get(job)).data()?.status !== "processing") return;
    const done = { status: decision, resolvedAt: FieldValue.serverTimestamp() };
    const approved = decision === "approved";
    const account = await profileRef(db, approved ? item.payerUid : item.shopUid, tx);
    tx.update(account, { balance: FieldValue.increment(item.amount), updatedAt: FieldValue.serverTimestamp() });
    if (approved) {
      const refund = db.collection("bank/ledger/transactions").doc();
      tx.create(refund, { type: "refund", originalTransactionId: job.id, cancellationRequestId: job.id,
        amount: item.amount, payerUid: item.payerUid, boothUid: item.shopUid, boothName: item.shopName,
        participantUids: item.participantUids, createdAt: FieldValue.serverTimestamp() });
      done.reversalTransactionId = refund.id;
    }
    tx.update(job, done);
  });
}

export const createPaymentReversalRequest = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const transactionId = String(request.data?.transactionId || "").trim();
  const kind = request.data?.kind === "refund" ? "refund" : "cancellation";
  if (!transactionId || transactionId.length > 160) throw new HttpsError("invalid-argument", "결제 기록을 찾을 수 없습니다.");
  const requestRef = db.doc(`bank/ledger/cancellationRequests/${transactionId}`), paymentRef = db.doc(`bank/ledger/transactions/${transactionId}`), configRef = db.doc("info/site");
  const result = await db.runTransaction(async (tx) => {
    const [existing, paymentSnap, configSnap] = await Promise.all([tx.get(requestRef), tx.get(paymentRef), tx.get(configRef)]);
    if (configSnap.exists && configSnap.data().refundEnabled === false) throw new HttpsError("failed-precondition", "환불·결제 취소 기능이 현재 중지되어 있습니다.");
    if (existing.exists) throw new HttpsError("already-exists", "이 결제 건에는 이미 환불 또는 결제 취소 요청이 있습니다.");
    if (!paymentSnap.exists || paymentSnap.data().type !== "payment") throw new HttpsError("not-found", "환불할 수 없는 결제 기록입니다.");
    const payment = paymentSnap.data(), isPayer = payment.payerUid === request.auth.uid, isShop = payment.boothUid === request.auth.uid;
    if (!isPayer && !isShop) throw new HttpsError("permission-denied", "결제 당사자만 요청할 수 있습니다.");
    const merchant = await readProfile(db, payment.boothUid, tx);
    const order = payment.orderId ? await tx.get(db.collection('bank/checkout/orders').doc(payment.orderId)) : null;
    await rejectMissedRefund(tx, db, payment, order);
    let boothId = order?.get('festivalBoothId') || merchant.get('settlementBoothId');
    if (!boothId) {
      const match=await tx.get(db.collection('info/booths/items').where('merchantUid','==',payment.boothUid).limit(1));
      boothId=match.docs[0]?.id;
    }
    if (boothId) tx.set(db.doc('info/booths/items/'+boothId+'/staff/refunds'),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
    tx.create(requestRef, { ...(boothId ? {boothId} : {}), transactionId, kind, requesterUid: request.auth.uid, shopUid: payment.boothUid, shopName: String(payment.boothName || "상점"), payerUid: payment.payerUid, amount: Number(payment.amount), memo: String(payment.memo || "").slice(0, 120), participantUids: [payment.payerUid, payment.boothUid], payerConsent: isPayer, shopConsent: isShop, status: "awaiting_consent", createdAt: FieldValue.serverTimestamp() });
    return { status: "awaiting_consent", kind };
  });
  await safeRtdbLog(`audit/transactions/reversals/${transactionId}`, { event: "requested", uid: request.auth.uid, kind, at: Date.now() });
  return result;
});

export const respondPaymentReversal = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["member", "teacher", "booth_rep", "student", "shop", "booth"]);
  const transactionId = String(request.data?.transactionId || "").trim(), approve = request.data?.approve === true;
  if (!transactionId || transactionId.length > 160) throw new HttpsError("invalid-argument", "환불·취소 요청을 찾을 수 없습니다.");
  const requestRef = db.doc(`bank/ledger/cancellationRequests/${transactionId}`), reversalTxRef = db.collection("bank/ledger/transactions").doc(), configRef = db.doc("info/site");
  const result = await db.runTransaction(async (tx) => {
    const [requestSnap, configSnap] = await Promise.all([tx.get(requestRef), tx.get(configRef)]);
    if (configSnap.exists && configSnap.data().refundEnabled === false) throw new HttpsError("failed-precondition", "환불·결제 취소 기능이 현재 중지되어 있습니다.");
    if (!requestSnap.exists) throw new HttpsError("not-found", "환불·취소 요청을 찾을 수 없습니다.");
    const reversal = requestSnap.data();
    if (reversal.status !== "awaiting_consent") throw new HttpsError("failed-precondition", "이미 처리된 환불·취소 요청입니다.");
    if (reversal.requesterUid === request.auth.uid || ![reversal.payerUid, reversal.shopUid].includes(request.auth.uid)) throw new HttpsError("permission-denied", "결제 상대방만 동의 또는 거절할 수 있습니다.");
    if (!approve) {
      tx.update(requestRef, { status: "declined", declinedBy: request.auth.uid, declinedAt: FieldValue.serverTimestamp() });
      return { status: "declined" };
    }
    const payerRef = await profileRef(db, reversal.payerUid, tx), shopRef = await profileRef(db, reversal.shopUid, tx), originalRef = db.doc(`bank/ledger/transactions/${transactionId}`);
    const [payerSnap, shopSnap, originalSnap] = await Promise.all([tx.get(payerRef), tx.get(shopRef), tx.get(originalRef)]);
    if (!payerSnap.exists || !shopSnap.exists || !originalSnap.exists || originalSnap.data().type !== "payment") throw new HttpsError("failed-precondition", "결제 당사자 정보를 확인할 수 없습니다.");
    const amount = Number(reversal.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || Number(shopSnap.data().balance || 0) < amount) throw new HttpsError("failed-precondition", "상점 포인트 잔액이 부족하여 처리할 수 없습니다.");
    await reconcileBoothRefund(tx, db, transactionId, originalSnap.data());
    tx.update(payerRef, { balance: Number(payerSnap.data().balance || 0) + amount, lastTransactionId: reversalTxRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(shopRef, { balance: Number(shopSnap.data().balance || 0) - amount, lastTransactionId: reversalTxRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(requestRef, { payerConsent: true, shopConsent: true, status: "approved", consentedBy: request.auth.uid, consentedAt: FieldValue.serverTimestamp(), reversalTransactionId: reversalTxRef.id });
    tx.create(reversalTxRef, { type: "cancellation", payerUid: reversal.payerUid, boothUid: reversal.shopUid, boothName: String(reversal.shopName || "상점"), amount, memo: `${reversal.kind === "refund" ? "환불" : "결제 취소"}: ${String(reversal.memo || "")}`.slice(0, 120), participantUids: [reversal.payerUid, reversal.shopUid], processedBy: "mutual_consent", cancellationRequestId: transactionId, originalTransactionId: transactionId, createdAt: FieldValue.serverTimestamp() });
    return { status: "approved", transactionId: reversalTxRef.id };
  });
  await safeRtdbUpdate(`audit/transactions/reversals/${transactionId}`, { event: result.status, respondedBy: request.auth.uid, at: Date.now() });
  return result;
});

// External merchant integration: shops request access, and only a level-1
// administrator can activate or rotate credentials. Existing reservation APIs
// remain separate and unchanged.
export const submitExternalMerchantIntegration = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const shopProfile = await requireActiveRole(request, ["shop", "booth"]);
  const displayName = String(request.data?.displayName || shopProfile.name || "").trim().slice(0, 60);
  const siteUrl = safeHttpsUrl(request.data?.siteUrl, "외부 사이트");
  const callbackUrl = request.data?.callbackUrl ? safeHttpsUrl(request.data.callbackUrl, "결제 완료 콜백") : "";
  const returnUrl = request.data?.returnUrl ? safeHttpsUrl(request.data.returnUrl, "결제 후 복귀") : "";
  const studentId = String(request.data?.studentId || "").trim();
  const contactName = String(request.data?.contactName || "").trim();
  const contact = String(request.data?.contact || "").trim();
  const purpose = String(request.data?.purpose || "").trim();
  const codespaceUrl = safeHttpsUrl(request.data?.codespaceUrl, "Codespace 주소");
  const backend = String(request.data?.backend || "").trim();
  const hasApiKey = request.data?.hasApiKey === true;
  const publicApiKey = hasApiKey ? String(request.data?.publicApiKey || "").trim() : "";
  if (!/^[0-9]{4,5}$/.test(studentId) || !contactName || contactName.length > 60 ||
      !contact || contact.length > 100 || !purpose || purpose.length > 500 ||
      !backend || backend.length > 100 || (hasApiKey && (!publicApiKey || publicApiKey.length > 2048))) throw new HttpsError("invalid-argument", "담당자와 개발 환경 정보를 확인해 주세요.");
  if (!displayName) throw new HttpsError("invalid-argument", "연동 이름을 입력해 주세요.");
  const requestRef = db.doc(`bank/checkout/externalMerchantRequests/${request.auth.uid}`);
  await db.runTransaction(async tx => {
    const existing = await tx.get(requestRef);
    if (existing.exists && existing.data().status === "approved") throw new HttpsError("failed-precondition", "이미 승인된 연동입니다.");
    tx.set(requestRef, {
    ownerUid: request.auth.uid,
    shopName: String(shopProfile.name || "상점").slice(0, 60),
    displayName,
    siteUrl,
    callbackUrl,
    returnUrl,
    studentId, contactName, contact, purpose, codespaceUrl, backend, hasApiKey, publicApiKey,
    status: "pending",
    requestedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    });
  });
  await safeRtdbLog(`audit/operations/externalMerchants/${request.auth.uid}`, { event: "requested", by: request.auth.uid, at: Date.now() });
  return { status: "pending" };
});

export const getMyExternalMerchantIntegration = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, ["shop", "booth"]);
  const requestSnap = await db.doc(`bank/checkout/externalMerchantRequests/${request.auth.uid}`).get();
  if (!requestSnap.exists) return { request: null, merchant: null };
  const item = requestSnap.data();
  let merchant = null;
  if (item.merchantId) {
    const merchantSnap = await db.doc(`bank/checkout/externalMerchants/${item.merchantId}`).get();
    if (merchantSnap.exists) {
      const data = merchantSnap.data();
      merchant = { id: merchantSnap.id, status: data.status, displayName: data.displayName, siteUrl: data.siteUrl, callbackUrl: data.callbackUrl, returnUrl: data.returnUrl };
    }
  }
  return { request: { status: item.status, displayName: item.displayName, siteUrl: item.siteUrl, callbackUrl: item.callbackUrl, returnUrl: item.returnUrl, studentId: item.studentId || "", contactName: item.contactName || "", contact: item.contact || "", purpose: item.purpose || "", codespaceUrl: item.codespaceUrl || "", backend: item.backend || "", hasApiKey: item.hasApiKey === true, publicApiKey: item.publicApiKey || "", merchantId: item.merchantId || null, rejectionReason: item.rejectionReason || "" }, merchant };
});

export const createExternalCheckout = onRequest({ region: REGION, secrets: [reservationPaymentSecret], cors: false }, async (req, res) => {
  try {
    if (req.method !== "POST") throw new HttpsError("invalid-argument", "POST 요청만 허용됩니다.");
    const merchantId = String(req.get("x-bank-merchant") || "").trim();
    if (!/^ext_[a-f0-9]{18}$/.test(merchantId)) throw new HttpsError("permission-denied", "외부 상점 식별자를 확인하지 못했습니다.");
    const merchantRef = db.doc(`bank/checkout/externalMerchants/${merchantId}`), merchantSnap = await merchantRef.get();
    if (!merchantSnap.exists || merchantSnap.data().status !== "active") throw new HttpsError("permission-denied", "승인된 외부 상점이 아닙니다.");
    const merchant = merchantSnap.data();
    if (!merchant.callbackUrl || !merchant.returnUrl) throw new HttpsError("failed-precondition", "서버 연동 주소가 등록되지 않았습니다.");
    const ownerSnap = await readProfile(db, merchant.ownerUid);
    if (!ownerSnap.exists || ownerSnap.data().status !== "active" || !["shop", "booth"].includes(ownerSnap.data().role)) throw new HttpsError("permission-denied", "외부 상점 소유자 계정을 사용할 수 없습니다.");
    requireExternalApiKey(req, merchant);
    const externalOrderId = String(req.body?.externalOrderId || "").trim();
    const title = String(req.body?.title || "").trim().slice(0, 80);
    const amount = positiveInteger(req.body?.amount, "결제 금액");
    if (!/^[A-Za-z0-9_-]{8,160}$/.test(externalOrderId) || !title) throw new HttpsError("invalid-argument", "외부 주문 정보가 올바르지 않습니다.");
    const configSnap = await db.doc("info/site").get(), config = configSnap.exists ? configSnap.data() : {};
    if (config.systemOpen === false || config.paymentsEnabled === false || amount < Number(config.minPayment || 1) || amount > Number(config.maxPayment || 1000000)) throw new HttpsError("failed-precondition", "현재 허용되지 않는 결제 금액입니다.");
    const checkoutId = crypto.createHash("sha256").update(`${merchantId}:${externalOrderId}`).digest("hex");
    const checkoutRef = db.doc(`bank/checkout/externalCheckouts/${checkoutId}`);
    const checkout = await db.runTransaction(async (tx) => {
      const existing = await tx.get(checkoutRef);
      if (existing.exists) {
        const data = existing.data();
        if (data.amount !== amount || data.title !== title || data.merchantId !== merchantId) throw new HttpsError("already-exists", "기존 주문 정보와 일치하지 않습니다.");
        return { id: checkoutRef.id, ...data };
      }
      const data = { merchantId, merchantUid: merchant.ownerUid, merchantName: merchant.displayName, externalOrderId, title, amount, callbackUrl: merchant.callbackUrl, returnUrl: merchant.returnUrl, status: "pending", callbackState: "pending", createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + EXTERNAL_CHECKOUT_TTL_MS) };
      tx.create(checkoutRef, data);
      return { id: checkoutRef.id, ...data };
    });
    res.status(200).json({ checkoutId: checkout.id, paymentUrl: `https://bokseong.github.io/bank/payment.html?externalCheckout=${encodeURIComponent(checkout.id)}`, expiresAt: checkout.expiresAt?.toMillis?.() || Date.now() + EXTERNAL_CHECKOUT_TTL_MS });
  } catch (error) {
    logger.warn("external checkout rejected", { message: error.message });
    res.status(error instanceof HttpsError && error.code === "permission-denied" ? 403 : 400).json({ error: error.message || "외부 결제 요청을 처리할 수 없습니다." });
  }
});

export const getExternalCheckout = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[a-f0-9]{64}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "외부 결제 요청을 찾을 수 없습니다.");
  const snapshot = await db.doc(`bank/checkout/externalCheckouts/${checkoutId}`).get();
  if (!snapshot.exists) throw new HttpsError("not-found", "외부 결제 요청을 찾을 수 없습니다.");
  const item = snapshot.data();
  if (item.status === "pending" && item.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "결제 시간이 만료되었습니다. 외부 사이트에서 다시 시도해 주세요.");
  return { checkout: { id: snapshot.id, merchantName: item.merchantName, title: item.title, amount: item.amount, status: item.status } };
});

export const payExternalCheckout = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, secrets: [reservationPaymentSecret] }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[a-f0-9]{64}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "외부 결제 요청을 찾을 수 없습니다.");
  const checkoutRef = db.doc(`bank/checkout/externalCheckouts/${checkoutId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const checkoutSnap = await tx.get(checkoutRef);
    if (!checkoutSnap.exists) throw new HttpsError("not-found", "외부 결제 요청을 찾을 수 없습니다.");
    const checkout = checkoutSnap.data();
    if (checkout.status === "paid") {
      if (checkout.payerUid !== request.auth.uid) throw new HttpsError("already-exists", "이미 다른 사용자가 결제한 주문입니다.");
      return { alreadyPaid: true, transactionId: checkout.transactionId, checkout: { id: checkoutSnap.id, ...checkout } };
    }
    if (checkout.status !== "pending" || checkout.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "결제 요청이 만료되었거나 사용할 수 없습니다.");
    const [payerSnap, merchantSnap, externalMerchantSnap, configSnap] = await Promise.all([readProfile(db, request.auth.uid, tx), tx.get(await profileRef(db, checkout.merchantUid, tx)), tx.get(db.doc(`bank/checkout/externalMerchants/${checkout.merchantId}`)), tx.get(db.doc("info/site"))]);
    if (payerSnap.get('withdrawalId') || !paymentRoles.includes(normalizeRole(payerSnap.data()?.role)) || hasBoothSession(payerSnap.data(), request.auth)) throw new HttpsError("permission-denied", "일반 모드에서 결제하세요.");
    const config = configSnap.exists ? configSnap.data() : {};
    if (config.systemOpen === false || config.paymentsEnabled === false) throw new HttpsError("failed-precondition", "현재 결제가 중지되어 있습니다.");
    if (!payerSnap.exists || payerSnap.data().status !== "active" || Number(payerSnap.data().balance || 0) < checkout.amount) throw new HttpsError("failed-precondition", "포인트 잔액이 부족합니다.");
    if (!externalMerchantSnap.exists || externalMerchantSnap.data().status !== "active" || externalMerchantSnap.data().ownerUid !== checkout.merchantUid) throw new HttpsError("failed-precondition", "외부 상점 연동이 중지되었거나 변경되었습니다.");
    if (!merchantSnap.exists || merchantSnap.data().status !== "active" || !["shop", "booth"].includes(merchantSnap.data().role)) throw new HttpsError("failed-precondition", "상점 계정을 사용할 수 없습니다.");
    tx.update(payerSnap.ref, { balance: Number(payerSnap.data().balance || 0) - checkout.amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(merchantSnap.ref, { balance: Number(merchantSnap.data().balance || 0) + checkout.amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(checkoutRef, { status: "paid", payerUid: request.auth.uid, transactionId: transactionRef.id, paidAt: FieldValue.serverTimestamp(), callbackState: "pending", callbackLastAttemptAt: FieldValue.serverTimestamp(), callbackNextRetryAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { type: "external_payment", payerUid: request.auth.uid, boothUid: checkout.merchantUid, boothName: checkout.merchantName, amount: checkout.amount, memo: `${checkout.title} 외부 결제`.slice(0, 120), externalOrderId: checkout.externalOrderId, checkoutId: checkoutSnap.id, participantUids: [request.auth.uid, checkout.merchantUid], createdAt: FieldValue.serverTimestamp() });
    return { alreadyPaid: false, transactionId: transactionRef.id, checkout: { id: checkoutSnap.id, ...checkout } };
  });
  if (!result.alreadyPaid) await deliverExternalCallback(checkoutRef);
  const returnUrl = new URL(result.checkout.returnUrl);
  returnUrl.searchParams.set("bankCheckout", checkoutId);
  returnUrl.searchParams.set("paymentResult", "paid");
  return { ok: true, alreadyPaid: result.alreadyPaid, returnUrl: returnUrl.toString() };
});

// 웹과 입금 수집기는 상품권 묶음과 관리자 설정형 기한을 적용하는 V2 경로를 사용한다.
const TOPUP_PACKAGES_V2 = [1000, 5000, 10000, 15000, 20000];
const MAX_TOPUP_CART_TOTAL = 20000;
// 사용자는 원금보다 최대 30원 적은 고유 금액을 송금한다. 같은 금액은
// 유효 시간 동안 잠그므로, 같은 충전 총액 기준 동시 30건까지 식별할 수 있다.
const MIN_TOPUP_DISCOUNT = 1;
const MAX_TOPUP_DISCOUNT = 30;
function normalizeTopUpCart(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpsError("invalid-argument", "상품권 수량을 확인해 주세요.");
  let total = 0;
  const quantities = {};
  for (const amount of TOPUP_PACKAGES_V2) {
    const quantity = Number(raw[amount] || 0);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 20) throw new HttpsError("invalid-argument", "상품권 수량이 올바르지 않습니다.");
    if (quantity) quantities[amount] = quantity;
    total += amount * quantity;
  }
  if (!total || total > MAX_TOPUP_CART_TOTAL) throw new HttpsError("invalid-argument", "상품권 구매 합계는 1,000원 이상 20,000원 이하여야 합니다.");
  return { quantities, total };
}

async function allocateTopUpOrderV2({ uid, cart, config, queueRef = null }) {
  const userLockRef = db.doc(`bank/topup/topUpUserLocks/${uid}`);
  const start = crypto.randomInt(MIN_TOPUP_DISCOUNT, MAX_TOPUP_DISCOUNT + 1);
  for (let offset = 0; offset <= MAX_TOPUP_DISCOUNT - MIN_TOPUP_DISCOUNT; offset += 1) {
    const subsidyAmount = MIN_TOPUP_DISCOUNT + ((start - MIN_TOPUP_DISCOUNT + offset) % (MAX_TOPUP_DISCOUNT - MIN_TOPUP_DISCOUNT + 1));
    const transferAmount = cart.total - subsidyAmount;
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${transferAmount}`);
    const orderRef = db.collection("bank/topup/topUpOrders").doc();
    const expiresAt = await db.runTransaction(async (tx) => {
      const now = Date.now();
      if (queueRef) {
        const [queueSnap, headSnap, userLockSnap] = await Promise.all([
          tx.get(queueRef),
          tx.get(db.collection("bank/topup/topUpOrderQueues").where("requestedPoints", "==", cart.total).where("status", "==", "waiting").where("expiresAt", ">", Timestamp.fromMillis(now))),
          tx.get(userLockRef),
        ]);
        if (!queueSnap.exists || queueSnap.data().status !== "waiting" || queueSnap.data().expiresAt?.toMillis?.() <= now) {
          if (queueSnap.exists && queueSnap.data().status === "waiting") tx.update(queueRef, { status: "expired", expiredAt: FieldValue.serverTimestamp() });
          return false;
        }
        const head = headSnap.docs.reduce((earliest, item) => !earliest || Number(item.data().sequence || 0) < Number(earliest.data().sequence || 0) ? item : earliest, null);
        if (!head || head.id !== queueRef.id) return false;
        if (userLockSnap.exists && ["pending", "queued"].includes(userLockSnap.data().state) && userLockSnap.data().reuseAfter?.toMillis?.() > now && userLockSnap.data().itemId !== queueRef.id) {
          throw new HttpsError("failed-precondition", "이미 처리 대기 중인 자동 충전 요청이 있습니다.");
        }
      } else {
        const userLockSnap = await tx.get(userLockRef);
        if (userLockSnap.exists && ["pending", "queued"].includes(userLockSnap.data().state) && userLockSnap.data().reuseAfter?.toMillis?.() > now) {
          throw new HttpsError("failed-precondition", "이미 처리 대기 중인 자동 충전 요청이 있습니다.");
        }
      }
      const lock = await tx.get(lockRef);
      if (lock.exists && lock.get("state") !== "paid" && lock.get("reuseAfter")?.toMillis?.() > now) return false;
      const expiresAt = Timestamp.fromMillis(Date.now() + ORDER_TTL_MS);
      const reuseAfter = Timestamp.fromMillis(expiresAt.toMillis() + TOPUP_LOCK_GRACE_MS);
      tx.set(lockRef, { orderId: orderRef.id, transferAmount, requestedPoints: cart.total, subsidyAmount, reuseAfter, state: "reserved", version: 2, updatedAt: FieldValue.serverTimestamp() });
      tx.set(orderRef, {
        version: 2, uid, packageQuantities: cart.quantities, requestedPoints: cart.total, transferAmount, subsidyAmount,
        status: "pending", createdAt: FieldValue.serverTimestamp(), expiresAt,
        bankAccountLabel: String(config.bankAccountLabel || "학생회 운영 계좌").slice(0, 60),
        bankAccountNumber: String(config.bankAccountNumber || "").replace(/\s/g, "").slice(0, 32),
      });
      tx.set(userLockRef, { state: "pending", itemId: orderRef.id, reuseAfter, updatedAt: FieldValue.serverTimestamp() });
      if (queueRef) tx.update(queueRef, { status: "assigned", orderId: orderRef.id, assignedAt: FieldValue.serverTimestamp() });
      return expiresAt;
    });
    if (expiresAt) {
      await safeRtdbLog(`audit/transactions/collector/orders/${orderRef.id}`, { event: queueRef ? "order_assigned_from_queue_v2" : "order_created_v2", uid, requestedPoints: cart.total, transferAmount, subsidyAmount, expiresAt: expiresAt.toMillis(), at: Date.now() });
      return { orderId: orderRef.id, requestedPoints: cart.total, packageQuantities: cart.quantities, transferAmount, subsidyAmount, expiresAt: expiresAt.toMillis(), bankAccountLabel: String(config.bankAccountLabel || "학생회 운영 계좌"), bankAccountNumber: String(config.bankAccountNumber || "") };
    }
  }
  return null;
}

export const createTopUpOrderV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  if (Object.prototype.hasOwnProperty.call(request.data || {}, "uid")) throw new HttpsError("invalid-argument", "일반회원 충전은 본인 계정에만 신청할 수 있습니다.");
  const cart = normalizeTopUpCart(request.data?.packageQuantities);
  const [userSnap, configSnap] = await Promise.all([readProfile(db, request.auth.uid), db.doc("info/site").get()]);
  if (!userSnap.exists || userSnap.data().status !== "active" || (!autoTopupRoles.includes(normalizeRole(userSnap.data().role)) || (userSnap.data().boothSession && userSnap.data().boothSession.authTime === request.auth.token.auth_time))) throw new HttpsError("permission-denied", "일반회원 계정만 자동 충전을 신청할 수 있습니다.");
  const config = configSnap.exists ? configSnap.data() : {};
  if (config.systemOpen === false || config.topupEnabled === false || config.autoTopupEnabled !== true) throw new HttpsError("failed-precondition", "자동 계좌 충전이 현재 중지되어 있습니다.");
  const now = Date.now();
  const [activeOrder, activeQueue] = await Promise.all([
    db.collection("bank/topup/topUpOrders").where("uid", "==", request.auth.uid).where("status", "==", "pending").limit(10).get(),
    db.collection("bank/topup/topUpOrderQueues").where("uid", "==", request.auth.uid).where("status", "==", "waiting").limit(10).get(),
  ]);
  if (activeOrder.docs.some((item) => item.data().expiresAt?.toMillis?.() > now) || activeQueue.docs.some((item) => item.data().expiresAt?.toMillis?.() > now)) {
    throw new HttpsError("failed-precondition", "이미 처리 대기 중인 자동 충전 요청이 있습니다. 기존 요청을 완료하거나 만료 후 다시 시도해 주세요.");
  }
  const allocated = await allocateTopUpOrderV2({ uid: request.auth.uid, cart, config });
  if (allocated) return { queued: false, ...allocated };
  const queueRef = db.collection("bank/topup/topUpOrderQueues").doc();
  const counterRef = db.doc(`bank/topup/topUpQueueCounters/${cart.total}`);
  const queued = await db.runTransaction(async (tx) => {
    const userLockRef = db.doc(`bank/topup/topUpUserLocks/${request.auth.uid}`);
    const [counter, userLock] = await Promise.all([tx.get(counterRef), tx.get(userLockRef)]);
    if (userLock.exists && ["pending", "queued"].includes(userLock.data().state) && userLock.data().reuseAfter?.toMillis?.() > Date.now()) {
      throw new HttpsError("failed-precondition", "이미 처리 대기 중인 자동 충전 요청이 있습니다.");
    }
    const sequence = Number(counter.data()?.nextSequence || 0) + 1;
    tx.set(counterRef, { nextSequence: sequence, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.create(queueRef, { uid: request.auth.uid, requestedPoints: cart.total, packageQuantities: cart.quantities, sequence, status: "waiting", createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + TOPUP_QUEUE_TTL_MS) });
    tx.set(userLockRef, { state: "queued", itemId: queueRef.id, reuseAfter: Timestamp.fromMillis(Date.now() + TOPUP_QUEUE_TTL_MS), updatedAt: FieldValue.serverTimestamp() });
    return sequence;
  });
  await safeRtdbLog(`audit/transactions/collector/queues/${queueRef.id}`, { event: "queued", uid: request.auth.uid, requestedPoints: cart.total, sequence: queued, at: Date.now() });
  return { queued: true, queueId: queueRef.id, requestedPoints: cart.total, sequence: queued };
});

export const claimQueuedTopUpOrderV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const queueId = String(request.data?.queueId || "").trim();
  if (!queueId || queueId.length > 160) throw new HttpsError("invalid-argument", "대기 요청을 찾을 수 없습니다.");
  const queueRef = db.doc(`bank/topup/topUpOrderQueues/${queueId}`);
  const [profileSnap, configSnap, queueSnap] = await Promise.all([readProfile(db, request.auth.uid), db.doc("info/site").get(), queueRef.get()]);
  if (!profileSnap.exists || profileSnap.data().status !== "active" || (!autoTopupRoles.includes(normalizeRole(profileSnap.data().role)) || (profileSnap.data().boothSession && profileSnap.data().boothSession.authTime === request.auth.token.auth_time))) throw new HttpsError("permission-denied", "일반회원 계정만 자동 충전을 신청할 수 있습니다.");
  if (!queueSnap.exists || queueSnap.data().uid !== request.auth.uid) throw new HttpsError("permission-denied", "대기 요청을 확인할 수 없습니다.");
  if (queueSnap.data().status === "assigned") return { queued: false, orderId: queueSnap.data().orderId, assigned: true };
  if (queueSnap.data().status !== "waiting") throw new HttpsError("failed-precondition", "사용할 수 없는 대기 요청입니다.");
  if (queueSnap.data().expiresAt?.toMillis?.() <= Date.now()) {
    await queueRef.update({ status: "expired", expiredAt: FieldValue.serverTimestamp() });
    throw new HttpsError("failed-precondition", "대기 시간이 만료되었습니다. 다시 충전을 신청해 주세요.");
  }
  const config = configSnap.exists ? configSnap.data() : {};
  if (config.systemOpen === false || config.topupEnabled === false || config.autoTopupEnabled !== true) throw new HttpsError("failed-precondition", "자동 계좌 충전이 현재 중지되어 있습니다.");
  const cart = normalizeTopUpCart(queueSnap.data().packageQuantities);
  const allocated = await allocateTopUpOrderV2({ uid: request.auth.uid, cart, config, queueRef });
  if (allocated) return { queued: false, ...allocated };
  const waiting = await db.collection("bank/topup/topUpOrderQueues").where("requestedPoints", "==", cart.total).where("status", "==", "waiting").orderBy("sequence").get();
  const activeWaiting = waiting.docs.filter((item) => item.data().expiresAt?.toMillis?.() > Date.now());
  const index = activeWaiting.findIndex((item) => item.id === queueId);
  const position = index >= 0 ? index + 1 : 1;
  return { queued: true, queueId, position };
});

// Flutter cloud_functions는 1회용 App Check 토큰 옵션을 제공하지 않는다.
// 이 경로는 활성 App Check와 Android Keystore 서명·등록 기기·이벤트 중복 방지로 검증한다.
export const ingestDepositNotificationV2 = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const collectorProfile = await requireActiveRole(request, ["deposit_checker", "admin1", "admin"]);
  if (!["admin1", "admin"].includes(collectorProfile.role) && request.auth.token.collector !== true) throw new HttpsError("permission-denied", "등록된 입금 수집기만 사용할 수 있습니다.");
  const raw = request.data?.event || {};
  const amount = positiveInteger(raw.amount, "입금 금액");
  const receivedAt = positiveInteger(raw.receivedAt, "수신 시각");
  const deviceId = String(raw.deviceId || "").trim(), notificationKey = String(raw.notificationKey || "").trim().slice(0, 200), sourcePackage = String(raw.sourcePackage || "").trim().slice(0, 160), nonce = String(raw.nonce || "").trim().slice(0, 120), signature = String(raw.signature || "");
  if (!deviceId || !notificationKey || !sourcePackage || !nonce || !signature) throw new HttpsError("invalid-argument", "입금 알림 정보가 완전하지 않습니다.");
  if (Math.abs(Date.now() - receivedAt) > MAX_NOTIFICATION_AGE_MS) throw new HttpsError("failed-precondition", "너무 오래된 알림입니다.");
  const deviceSnap = await db.doc(`bank/topup/collectorDevices/${deviceId}`).get();
  const device = deviceSnap.data();
  const packageAllowed = Array.isArray(device?.allowedPackages) && device.allowedPackages.includes(sourcePackage);
  if (!deviceSnap.exists || device.uid !== request.auth.uid || device.status !== "active") throw new HttpsError("permission-denied", "등록되지 않은 수집기입니다.");
  const event = { deviceId, notificationKey, sourcePackage, receivedAt, amount, senderName: safeSenderName(raw.senderName), nonce };
  if (!verifySignature(device.publicKeySpki, canonicalEvent(event), signature)) throw new HttpsError("permission-denied", "수집기 서명을 검증하지 못했습니다.");
  const eventId = eventHash(event), eventRef = db.doc(`bank/topup/depositEvents/${eventId}`), lockRef = db.doc(`bank/topup/topupAmountLocks/${amount}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const [seen, lock] = await Promise.all([tx.get(eventRef), tx.get(lockRef)]);
    if (seen.exists) return { state: "duplicate" };
    if (!packageAllowed) {
      const orderId = lock.exists && lock.data().state === "reserved" && lock.data().version === 2 ? String(lock.data().orderId || "") : "";
      tx.create(eventRef, { ...event, orderId, state: "review_required", reason: "unregistered_source", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "unregistered_source" };
    }
    if (!lock.exists || lock.data().state !== "reserved" || lock.data().version !== 2) {
      tx.set(eventRef, { ...event, state: "review_required", reason: "no_pending_v2_amount", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "no_pending_v2_amount" };
    }
    const orderRef = db.doc(`bank/topup/topUpOrders/${lock.data().orderId}`);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists || orderSnap.data().version !== 2 || orderSnap.data().status !== "pending" || orderSnap.data().expiresAt?.toMillis?.() <= Date.now()) {
      tx.set(eventRef, { ...event, orderId: lock.data().orderId, state: "review_required", reason: "order_expired", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "order_expired" };
    }
    const order = orderSnap.data();
    // 재사용된 금액은 현재 주문이 열린 뒤 수신한 알림만 연결한다.
    if (event.receivedAt < (order.createdAt?.toMillis?.() || Date.now())) {
      tx.create(eventRef, { ...event, state: "review_required", reason: "received_before_order", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "received_before_order" };
    }
    if (event.receivedAt > order.expiresAt.toMillis()) {
      tx.create(eventRef, { ...event, state: "review_required", reason: "received_after_deadline", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "received_after_deadline" };
    }
    if (Number(order.transferAmount) !== amount || !Number.isSafeInteger(Number(order.requestedPoints)) || Number(order.requestedPoints) < 1000 || Number(order.requestedPoints) > MAX_TOPUP_CART_TOTAL) {
      tx.set(eventRef, { ...event, orderId: orderRef.id, state: "review_required", reason: "invalid_order", createdAt: FieldValue.serverTimestamp() });
      return { state: "review_required", reason: "invalid_order" };
    }
    const userRef = await profileRef(db, order.uid, tx);
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists || userSnap.data().status !== "active" || !autoTopupRoles.includes(normalizeRole(userSnap.data().role))) throw new HttpsError("failed-precondition", "충전 대상 계정을 사용할 수 없습니다.");
    tx.update(userRef, { balance: Number(userSnap.data().balance || 0) + Number(order.requestedPoints), lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { status: "paid", paidAt: FieldValue.serverTimestamp(), depositEventId: eventId, transactionId: transactionRef.id, senderName: event.senderName });
    tx.update(lockRef, { state: "paid", depositEventId: eventId, reuseAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`bank/topup/topUpUserLocks/${order.uid}`), { state: "paid", itemId: orderRef.id, reuseAfter: Timestamp.fromMillis(Date.now()), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.create(transactionRef, { type: "topup", uid: order.uid, amount: Number(order.requestedPoints), cashAmount: amount, subsidyAmount: Number(order.subsidyAmount || 0), memo: "운영 계좌 입금 자동 확인", participantUids: [order.uid], processedBy: `collector:${deviceId}`, topUpOrderId: orderRef.id, depositEventId: eventId, createdAt: FieldValue.serverTimestamp() });
    tx.create(eventRef, { ...event, orderId: orderRef.id, transactionId: transactionRef.id, state: "paid", createdAt: FieldValue.serverTimestamp() });
    return { state: "paid", orderId: orderRef.id, transactionId: transactionRef.id, uid: order.uid, requestedPoints: Number(order.requestedPoints), transferAmount: amount };
  });
  await safeRtdbLog(`audit/transactions/collector/deposits/${eventId}`, { ...result, actorUid:request.auth.uid, amount, deviceId, receivedAt, at: Date.now() });
  return { eventId, ...result };
});

// V2 충전 주문만 반환한다. 구형 경로는 배포된 이전 수집기와의 호환성을 위해
// 남아 있으나, 현재 관리자 화면과 수집기 앱은 이 목록을 사용한다.
export const listPendingTopUpOrdersV2 = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, ["deposit_checker", "admin1", "admin"]);
  const [pending, reviewEvents] = await Promise.all([
    db.collection("bank/topup/topUpOrders").where("status", "==", "pending").where("version", "==", 2).limit(100).get(),
    db.collection("bank/topup/depositEvents").where("state", "==", "review_required").limit(100).get(),
  ]);
  const orderRefs = new Map();
  pending.docs.forEach((item) => orderRefs.set(item.id, item));
  const missingOrderIds = [...new Set(reviewEvents.docs.map((item) => String(item.data().orderId || "")).filter(Boolean))].filter((id) => !orderRefs.has(id));
  const missingOrders = await Promise.all(missingOrderIds.map((id) => db.doc(`bank/topup/topUpOrders/${id}`).get()));
  missingOrders.forEach((item) => { if (item.exists) orderRefs.set(item.id, item); });
  const userIds = [...new Set([...orderRefs.values()].map((item) => String(item.data().uid || "")).filter(Boolean))];
  const users = await Promise.all(userIds.map(async (uid) => readProfile(db, uid)));
  const userById = new Map(users.filter((item) => item.exists).map((item) => [item.get("uid") || item.id, item.data()]));
  const orderView = (item) => {
    const order = item.data(), user = userById.get(order.uid) || {};
    return { id: item.id, uid: order.uid, name: String(user.name || "이름 미등록"), studentId: String(user.studentId || ""), requestedPoints: Number(order.requestedPoints || 0), transferAmount: Number(order.transferAmount || 0), subsidyAmount: Number(order.subsidyAmount || 0), status: order.status, extensionCount: Number(order.extensionCount || 0), createdAt: order.createdAt?.toMillis?.() || null, expiresAt: order.expiresAt?.toMillis?.() || null };
  };
  const orders = [...orderRefs.values()].filter((item) => item.data().status === "pending" && item.data().version === 2).map(orderView).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const reviews = reviewEvents.docs.map((item) => {
    const event = item.data(), order = event.orderId ? orderRefs.get(event.orderId) : null;
    return { id: item.id, orderId: String(event.orderId || ""), amount: Number(event.amount || 0), receivedAt: Number(event.receivedAt || 0) || null, senderName: String(event.senderName || ""), sourcePackage: String(event.sourcePackage || ""), reason: String(event.reason || "unknown"), createdAt: event.createdAt?.toMillis?.() || null, order: order ? orderView(order) : null };
  }).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return { orders, reviews };
});

export const confirmTopUpOrderV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const checker = await requireActiveRole(request, ["deposit_checker", "admin1", "admin"]);
  const orderId = String(request.data?.orderId || "").trim();
  const confirmedAmount = positiveInteger(request.data?.confirmedAmount, "확인 금액");
  if (!orderId || orderId.length > 160) throw new HttpsError("invalid-argument", "충전 요청을 찾을 수 없습니다.");
  const orderRef = db.doc(`bank/topup/topUpOrders/${orderId}`), eventRef = db.doc(`bank/topup/depositEvents/manual-${orderId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const [orderSnap, eventSnap] = await Promise.all([tx.get(orderRef), tx.get(eventRef)]);
    if (eventSnap.exists) return { state: "already_confirmed", transactionId: eventSnap.data().transactionId || null };
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.status === "expired" || (order.status === "pending" && order.expiresAt?.toMillis() <= Date.now())) {
      if (order.status === "pending") tx.update(orderRef,{status:"expired",expiredAt:FieldValue.serverTimestamp()});
      return {state:"expired_unpaid"};
    }
    if (order.status !== "pending") return { state: "already_confirmed", transactionId: order.transactionId || null };
    if (Number(order.transferAmount) !== confirmedAmount || order.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "입금 기한이 지났거나 은행 거래내역의 금액이 다릅니다.");
    const userRef = await profileRef(db, order.uid, tx), userSnap = await tx.get(userRef);
    if (!userSnap.exists || userSnap.data().status !== "active" || !autoTopupRoles.includes(normalizeRole(userSnap.data().role))) throw new HttpsError("failed-precondition", "충전 대상 계정을 사용할 수 없습니다.");
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${confirmedAmount}`), requestedPoints = Number(order.requestedPoints);
    const lock = await tx.get(lockRef);
    if (lock.get("state") !== "reserved" || lock.get("orderId") !== orderId) {
      throw new HttpsError("failed-precondition", "이 충전 요청에 배정된 고유 입금액을 확인할 수 없습니다.");
    }
    tx.update(userRef, { balance: Number(userSnap.data().balance || 0) + requestedPoints, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { status: "paid", paidAt: FieldValue.serverTimestamp(), depositEventId: eventRef.id, transactionId: transactionRef.id, confirmedBy: request.auth.uid, confirmationMethod: "manual" });
    tx.set(lockRef, { state: "paid", orderId, transferAmount: confirmedAmount, depositEventId: eventRef.id, reuseAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`bank/topup/topUpUserLocks/${order.uid}`), { state: "paid", itemId: orderId, reuseAfter: Timestamp.fromMillis(Date.now()), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.create(transactionRef, { type: "topup", uid: order.uid, amount: requestedPoints, cashAmount: confirmedAmount, subsidyAmount: Number(order.subsidyAmount || 0), memo: "입금 확인 담당자 수동 대조", participantUids: [order.uid], processedBy: request.auth.uid, topUpOrderId: orderId, depositEventId: eventRef.id, createdAt: FieldValue.serverTimestamp() });
    tx.create(eventRef, { state: "manual_paid", orderId, transactionId: transactionRef.id, amount: confirmedAmount, confirmedBy: request.auth.uid, checkerName: String(checker.name || "").slice(0, 40), createdAt: FieldValue.serverTimestamp() });
    return { state: "paid", transactionId: transactionRef.id, uid: order.uid, requestedPoints, transferAmount: confirmedAmount };
  });
  await safeRtdbLog(`audit/transactions/collector/manualConfirmations/${orderId}`, { ...result, checkerUid: request.auth.uid, amount: confirmedAmount, at: Date.now() });
  return result;
});

// 만료 후 늦게 업로드된 은행 알림은 자동으로 지급하지 않는다. 담당자가 해당
// 알림과 은행 거래내역을 직접 대조한 뒤에만 이 경로로 처리할 수 있다.
export const resolveTopUpReviewV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const checker = await requireActiveRole(request, ["deposit_checker", "admin1", "admin"]);
  const eventId = String(request.data?.eventId || "").trim();
  if (!/^[a-f0-9]{64}$/.test(eventId)) throw new HttpsError("invalid-argument", "입금 검토 기록을 찾을 수 없습니다.");
  const eventRef = db.doc(`bank/topup/depositEvents/${eventId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const eventSnap = await tx.get(eventRef);
    if (!eventSnap.exists) throw new HttpsError("not-found", "입금 검토 기록을 찾을 수 없습니다.");
    const event = eventSnap.data();
    if (event.state === "paid") return { state: "already_confirmed", transactionId: event.transactionId || null };
    if (event.state !== "review_required" || !event.orderId) throw new HttpsError("failed-precondition", "이 입금 기록은 자동으로 연결할 수 없습니다. 은행 거래내역을 보관하고 기부 부스에 문의해 주세요.");
    const orderRef = db.doc(`bank/topup/topUpOrders/${event.orderId}`), orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "연결된 충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.status === "paid") return { state: "already_confirmed", transactionId: order.transactionId || null };
    if (!["pending", "expired"].includes(order.status) || Number(order.transferAmount) !== Number(event.amount)) throw new HttpsError("failed-precondition", "충전 요청 상태 또는 입금 금액이 일치하지 않습니다.");
    const createdAt = order.createdAt?.toMillis?.() || 0, expiresAt = order.expiresAt?.toMillis?.() || 0, receivedAt = Number(event.receivedAt || 0);
    if (!createdAt || !expiresAt || !receivedAt || receivedAt < createdAt || receivedAt > expiresAt + NOTIFICATION_CLOCK_SKEW_MS) throw new HttpsError("failed-precondition", "입금 알림 시각이 요청 유효 시간과 맞지 않습니다.");
    const userRef = await profileRef(db, order.uid, tx), lockRef = db.doc(`bank/topup/topupAmountLocks/${Number(event.amount)}`), userLockRef = db.doc(`bank/topup/topUpUserLocks/${order.uid}`);
    const [userSnap, lockSnap, userLockSnap] = await Promise.all([tx.get(userRef), tx.get(lockRef), tx.get(userLockRef)]);
    if (!userSnap.exists || userSnap.data().status !== "active" || !autoTopupRoles.includes(normalizeRole(userSnap.data().role))) throw new HttpsError("failed-precondition", "충전 대상 계정을 사용할 수 없습니다.");
    tx.update(userRef, { balance: Number(userSnap.data().balance || 0) + Number(order.requestedPoints), lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { status: "paid", paidAt: FieldValue.serverTimestamp(), depositEventId: eventId, transactionId: transactionRef.id, confirmedBy: request.auth.uid, confirmationMethod: "late_notification_review" });
    tx.update(eventRef, { state: "paid", transactionId: transactionRef.id, reviewedBy: request.auth.uid, reviewerName: String(checker.name || "").slice(0, 40), reviewedAt: FieldValue.serverTimestamp() });
    if (lockSnap.exists && lockSnap.data().orderId === orderRef.id) tx.update(lockRef, { state: "paid", depositEventId: eventId, reuseAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    if (userLockSnap.exists && userLockSnap.data().itemId === orderRef.id) tx.update(userLockRef, { state: "paid", itemId: orderRef.id, reuseAfter: Timestamp.fromMillis(Date.now()), updatedAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { type: "topup", uid: order.uid, amount: Number(order.requestedPoints), cashAmount: Number(event.amount), subsidyAmount: Number(order.subsidyAmount || 0), memo: "지연 입금 알림 관리자 대조", participantUids: [order.uid], processedBy: request.auth.uid, topUpOrderId: orderRef.id, depositEventId: eventId, createdAt: FieldValue.serverTimestamp() });
    return { state: "paid", transactionId: transactionRef.id, uid: order.uid, requestedPoints: Number(order.requestedPoints), transferAmount: Number(event.amount) };
  });
  await safeRtdbLog(`audit/transactions/collector/reviewConfirmations/${eventId}`, { ...result, checkerUid: request.auth.uid, at: Date.now() });
  return result;
});

// 입금 확인 담당자가 대기 주문의 시간을 한 번 연장한다. 동일 고유 금액의 잠금도
// 함께 연장되어 다른 사용자에게 중복 발급되지 않는다.
export const extendTopUpOrderV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const actor = await requireActiveRole(request, [...autoTopupRoles, "deposit_checker", "admin1"]);
  const orderId = String(request.data?.orderId || "").trim();
  if (!orderId || orderId.length > 160) throw new HttpsError("invalid-argument", "충전 요청을 찾을 수 없습니다.");
  const orderRef = db.doc(`bank/topup/topUpOrders/${orderId}`);
  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.uid !== request.auth.uid && !["deposit_checker","admin1","admin"].includes(actor.role)) throw new HttpsError("permission-denied", "본인 충전 요청만 연장할 수 있습니다.");
    if (order.expiresAt.toMillis() <= Date.now()) throw new HttpsError("failed-precondition","입금 기한이 지났습니다.");
    if (order.status !== "pending") throw new HttpsError("failed-precondition", "이미 처리된 충전 요청입니다.");
    if (order.extensionCount === 1) throw new HttpsError("failed-precondition", "이 충전 요청은 이미 한 번 연장되었습니다.");
    const expiresAt = Timestamp.fromMillis(order.expiresAt.toMillis() + ORDER_TTL_MS);
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${Number(order.transferAmount)}`);
    const userLockRef = db.doc(`bank/topup/topUpUserLocks/${order.uid}`);
    const [lockSnap, userLockSnap] = await Promise.all([tx.get(lockRef), tx.get(userLockRef)]);
    if (!lockSnap.exists || lockSnap.data().orderId !== orderId || lockSnap.data().state !== "reserved") throw new HttpsError("failed-precondition", "고유 입금 금액 잠금 정보를 확인할 수 없습니다.");
    tx.update(orderRef, { expiresAt, extensionCount: 1, extendedAt: FieldValue.serverTimestamp() });
    tx.update(lockRef, { reuseAfter: Timestamp.fromMillis(expiresAt.toMillis() + TOPUP_LOCK_GRACE_MS), updatedAt: FieldValue.serverTimestamp() });
    if (userLockSnap.exists && userLockSnap.data().itemId === orderId) tx.update(userLockRef, { reuseAfter: Timestamp.fromMillis(expiresAt.toMillis() + TOPUP_LOCK_GRACE_MS), updatedAt: FieldValue.serverTimestamp() });
    return { expiresAt: expiresAt.toMillis() };
  });
});

// 만료된 주문과 대기열은 주기적으로 종료해 선두 대기자가 영구히 막히지 않게 한다.
export const expireStaleTopUpRequests = onSchedule({ region: REGION, schedule: "every 1 minutes", timeZone: "Asia/Seoul" }, async () => {
  const now = Timestamp.now();
  const [orders, queues] = await Promise.all([
    db.collection("bank/topup/topUpOrders").where("status", "==", "pending").where("expiresAt", "<=", now).limit(200).get(),
    db.collection("bank/topup/topUpOrderQueues").where("status", "==", "waiting").where("expiresAt", "<=", now).limit(200).get(),
  ]);
  const expireIfStillStale = async (ref, status) => db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const item = snapshot.data();
    if (!snapshot.exists || item.status !== status || item.expiresAt?.toMillis?.() > now.toMillis()) return false;
    tx.update(ref, { status: "expired", expiredAt: FieldValue.serverTimestamp() });
    return true;
  });
  const results = await Promise.allSettled([
    ...orders.docs.map((item) => expireIfStillStale(item.ref, "pending")),
    ...queues.docs.map((item) => expireIfStillStale(item.ref, "waiting")),
  ]);
  const expired = results.filter((result) => result.status === "fulfilled" && result.value).length;
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed) logger.error("some stale top-up requests could not be expired", { failed });
  logger.info("stale top-up requests expired", { candidates: orders.size + queues.size, expired, failed });
});

// 키오스크는 승인된 상점 계정으로 호출한다. 주문번호 재시도는 같은 주문을 반환한다.
export const createKioskOrder = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  const profile = await requireActiveRole(request, ["shop", "booth"]);
  const externalOrderId = String(request.data?.orderId || "").trim();
  const title = String(request.data?.title || "").trim();
  const amount = positiveInteger(request.data?.amount, "결제 금액");
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(externalOrderId) || !title || title.length > 80) throw new HttpsError("invalid-argument", "주문번호와 주문명을 확인해 주세요.");
  const uid = request.auth.uid;
  const id = sha256(`kiosk:${uid}:${externalOrderId}`);
  const ref = db.collection("bank/checkout/orders").doc(id);
  const order = await db.runTransaction(async tx => {
    const [existing, application, config, account] = await tx.getAll(ref, db.doc(`bank/checkout/externalMerchantRequests/${uid}`), db.doc("info/site"), await profileRef(db, uid, tx));
    const merchantId = application.data()?.merchantId;
    if (application.data()?.status !== "approved" || !merchantId) throw new HttpsError("permission-denied", "승인된 연동이 아닙니다.");
    const merchant = await tx.get(db.doc(`bank/checkout/externalMerchants/${merchantId}`));
    if (merchant.data()?.status !== "active" || merchant.data()?.ownerUid !== uid || account.data()?.status !== "active" || !["shop", "booth"].includes(account.data()?.role)) throw new HttpsError("permission-denied", "사용할 수 없는 상점입니다.");
    if (existing.exists) {
      const data = existing.data();
      if (data.shopUid !== uid || data.externalOrderId !== externalOrderId || data.amount !== amount || data.productName !== title) throw new HttpsError("already-exists", "같은 주문번호에 다른 주문이 있습니다.");
      return data;
    }
    const settings = config.data() || {};
    if (settings.systemOpen === false || settings.paymentsEnabled === false || amount < Number(settings.minPayment || 1) || amount > Number(settings.maxPayment || 1000000)) throw new HttpsError("failed-precondition", "현재 결제할 수 없는 금액입니다.");
    const data = { shopUid: uid, shopName: String(profile.name || "상점").slice(0, 60), productName: title, quantity: 1, amount, externalOrderId, merchantId, source: "kiosk", status: "pending", createdAt: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() + 5 * 60 * 1000) };
    tx.create(ref, data);
    return data;
  });
  return { orderId: id, qr: `BK1|${encodeURIComponent(id)}|${encodeURIComponent(uid)}`, status: order.status === "pending" && order.expiresAt.toMillis() <= Date.now() ? "expired" : order.status, expiresAt: order.expiresAt.toMillis() };
});

export const getKioskOrder = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  await requireActiveRole(request, ["shop", "booth"]);
  const id = String(request.data?.orderId || "");
  if (!/^[a-f0-9]{64}$/.test(id)) throw new HttpsError("invalid-argument", "주문을 확인해 주세요.");
  const snapshot = await db.doc(`bank/checkout/orders/${id}`).get();
  const order = snapshot.data();
  if (!order || order.source !== "kiosk" || order.shopUid !== request.auth.uid) throw new HttpsError("not-found", "주문을 찾을 수 없습니다.");
  return { status: order.status === "pending" && order.expiresAt.toMillis() <= Date.now() ? "expired" : order.status, amount: order.amount, transactionId: order.status === "paid" ? order.transactionId : null };
});

// QR 결제와 관리자 충전은 클라이언트 쓰기 규칙이 아니라 이 트랜잭션만 사용한다.
export const processOrderPayment = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true , timeoutSeconds: 120 }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const orderId = String(request.data?.orderId || "").trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(orderId)) throw new HttpsError("invalid-argument", "주문 QR 정보를 확인할 수 없습니다.");
  const orderRef = db.doc(`bank/checkout/orders/${orderId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError("not-found", "주문을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.bookingUid && order.bookingUid !== request.auth.uid) throw new HttpsError('permission-denied','본인 예약만 결제할 수 있습니다.');
    if (order.status === "paid") {
      if (order.payerUid !== request.auth.uid) throw new HttpsError("already-exists", "이미 다른 사용자가 결제한 주문입니다.");
      return { ok: true, alreadyPaid: true, transactionId: order.transactionId ?? null };
    }
    if (order.shopUid === request.auth.uid || order.status !== "pending" || !(order.expiresAt?.toMillis?.() > Date.now())) throw new HttpsError("failed-precondition", "주문 QR이 만료되었거나 사용할 수 없습니다.");
    const [payerSnap, shopSnap, configSnap] = await Promise.all([readProfile(db, request.auth.uid, tx), readProfile(db, order.shopUid, tx), tx.get(db.doc("info/site"))]);
    if (payerSnap.get('withdrawalId') || !paymentRoles.includes(normalizeRole(payerSnap.data()?.role)) || hasBoothSession(payerSnap.data(), request.auth)) throw new HttpsError("permission-denied", "일반 모드에서 결제하세요.");
    if (order.source === "kiosk") {
      const integration = await tx.get(db.doc(`bank/checkout/externalMerchants/${order.merchantId}`));
      if (integration.data()?.status !== "active" || integration.data()?.ownerUid !== order.shopUid) throw new HttpsError("failed-precondition", "상점 연동이 중지되었습니다.");
    }
    const config = configSnap.exists ? configSnap.data() : {};
    const amount = Number(order.amount);
    const freeBoothOrder = order.amount === 0 && order.festivalBoothId && order.items?.length > 0 &&
      order.items.every(item => item.price === 0 && Number.isSafeInteger(item.quantity) && item.quantity > 0);
    if (config.systemOpen === false || config.paymentsEnabled === false || !Number.isSafeInteger(amount) || (!freeBoothOrder && amount < Number(config.minPayment || 1)) || amount > Number(config.maxPayment || 1000000)) throw new HttpsError("failed-precondition", "현재 결제할 수 없는 주문입니다.");
    if (!payerSnap.exists || payerSnap.data().status !== "active" || Number(payerSnap.data().balance || 0) < amount) throw new HttpsError("failed-precondition", "포인트 잔액이 부족합니다.");
    if (!shopSnap.exists || shopSnap.data().status !== "active" || !shopSnap.get("systemMerchant") || !["settlement","shop","booth"].includes(shopSnap.get("role"))) throw new HttpsError("failed-precondition", "상점 계정을 사용할 수 없습니다.");
    let waitRowId;
    if (order.source === "councilOnsite") {
      const root = "reservation/council";
      const [settings, policy, queue, serial] = await tx.getAll(db.doc(root+"/settings/event"),db.doc(root+"/settings/onsiteQr"),
        db.doc(root+"/counters/queue"),db.doc(root+"/counters/reservation"));
      const paused = key => councilPauseActive(settings.data(), key);
      if (order.shopUid !== RESERVATION_MERCHANT_UID || payerSnap.get("withdrawalId") || policy.get("onsiteQrEnabled") !== true ||
          settings.get("breakActive") === true || paused("all") || order.items.some(item=>paused(item.menuId))) {
        throw new HttpsError("failed-precondition","학생회 현장 QR 결제가 중지되었습니다.");
      }
      const queueOrder = (queue.get("value") || 0) + 1, number = (serial.get("value") || 0) + 1;
      const ticket = db.doc(root+"/tickets/"+orderId);
      tx.set(queue.ref,{value:queueOrder},{merge:true});
      tx.set(serial.ref,{value:number},{merge:true});
      tx.create(ticket,{reservationNo:"R-"+String(number).padStart(4,"0"),studentIdNormalized:payerSnap.get("studentId") || "",
        studentName:payerSnap.get("name") || "",customerUid:request.auth.uid,menuId:order.items[0].menuId,menuName:order.productName,
        menuPrice:amount,items:order.items,itemCount:order.quantity,queueOrder,currentStatus:"waiting",holdCount:0,
        paymentMethod:"onsite",paymentStatus:"paid",paymentTransactionId:transactionRef.id,currentAction:"payment_confirmed",
        actionVersion:1,createdAt:FieldValue.serverTimestamp(),paidAt:FieldValue.serverTimestamp()});
    }
    if (order.festivalBoothId) {
      const boothRef = db.collection('info/booths/items').doc(order.festivalBoothId);
      const booth = (await tx.get(boothRef)).data();
      if (!booth || booth.merchantUid !== order.shopUid) throw new HttpsError('failed-precondition', '부스 결제 정보를 확인하세요.');
      const lines = order.items ?? [{name:order.productName,price:order.amount}];
      const blocked = lines.some(line => {
        if (!line.name && !order.items) return booth.products?.some(item=>item.soldOut);
        const matches = booth.products?.filter(item => item.name === line.name) || [];
        if (!order.items?.length && !booth.products?.length) return false;
        const priced = matches.filter(item=>item.price===line.price);
        return !(priced.length ? priced : matches).some(item=>!item.soldOut);
      });
      if (blocked) throw new HttpsError('failed-precondition','품절되거나 판매가 종료된 상품은 결제할 수 없습니다.');
      const available = lines.every(line => booth.products?.some(item => item.name === line.name && item.price === line.price && !item.soldOut));
      if (order.source === 'boothReservation') {
        if (!booth.visible || booth.breakActive || booth.breakUntil > Date.now() || payerSnap.get('withdrawalId')) throw new HttpsError('failed-precondition','지금은 예약을 확정할 수 없습니다.');
        const guard = db.doc('reservation/'+boothRef.id).collection('bookingLimits').doc(request.auth.uid);
        const limits = (await tx.get(guard)).data();
        waitRowId = createBookingTicket(tx, boothRef, booth, request.auth.uid, payerSnap.get('name'), orderId, lines).rowId;
        if (limits) tx.update(guard,{pending:limits.pending.filter(entry=>entry.id !== orderId)});
      } else {
        if (booth.onsiteQrEnabled === false) throw new HttpsError("failed-precondition","현장 QR 결제가 중지되었습니다.");
        if (booth.acceptIssuedQr === false && (booth.breakActive || booth.breakUntil > Date.now() || !available)) {
          throw new HttpsError("failed-precondition","휴식 또는 품절로 기존 QR 결제가 마감되었습니다.");
        }
        ({rowId:waitRowId} = await joinBooth(tx, boothRef, booth, request.auth.uid, payerSnap.get('name'), 'payment-' + orderId, 'onsite', order.items));
      }
    }
    if (freeBoothOrder) {
      tx.update(orderRef, {waitRowId, status:"paid", payerUid:request.auth.uid, paidAt:FieldValue.serverTimestamp()});
      return {ok:true, alreadyPaid:false, transactionId:null};
    }
    tx.update(payerSnap.ref, { balance: Number(payerSnap.data().balance || 0) - amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(shopSnap.ref, { balance: Number(shopSnap.data().balance || 0) + amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { ...(waitRowId ? {waitRowId} : {}), status: "paid", payerUid: request.auth.uid, transactionId: transactionRef.id, paidAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { ...(order.source === "councilOnsite" ? {type:"reservation_payment",reservationId:orderId} : {type:"payment"}), payerUid: request.auth.uid, boothUid: order.shopUid, boothName: String(order.shopName || "상점").slice(0, 60), buyerStudentId: String(payerSnap.get("studentId") || ""), amount, memo: `${String(order.productName || "상품").slice(0, 80)} ${Number(order.quantity || 1)}개`.slice(0, 120), orderId, participantUids: [request.auth.uid, order.shopUid], createdAt: FieldValue.serverTimestamp() });
    return { ok: true, alreadyPaid: false, transactionId: transactionRef.id };
  }, {maxAttempts: 9}).catch(async error => {
    if (![10, 4, 14, 'aborted', 'deadline-exceeded', 'unavailable'].includes(error.code)) throw error;
    const latest = await orderRef.get();
    if (latest.get('status') === 'paid' && latest.get('payerUid') === request.auth.uid) {
      return {ok:true, alreadyPaid:true, transactionId:latest.get('transactionId') ?? null};
    }
    throw new HttpsError('aborted','결제가 몰리고 있습니다. 같은 주문으로 다시 확인해 주세요.');
  });
});

export const listVisibleMembers = onCall({region:REGION,enforceAppCheck:true}, async request => {
  const actor = await requireActiveRole(request, creditOperatorRoles);
  const role = normalizeRole(actor.role);
  const targets = ['member','student','teacher','booth_rep','class_rep','deposit_checker','admin3','admin2'];
  if (role === 'field_admin') targets.push('field_admin');
  const members = db.collection('users');
  const visible = role === 'admin1' ? members : members.where('role','in',targets);
  const result = await visible.select('name','studentId','role','systemMerchant').get();
  return {members:result.docs.filter(doc => !doc.get('systemMerchant')).map(doc => ({
    name:doc.get('name') || '', studentId:doc.get('studentId') || '', role:normalizeRole(doc.get('role'))
  })).sort((a,b)=>a.studentId.localeCompare(b.studentId,'ko'))};
});

export const findTopupRecipients = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  const actor = await requireActiveRole(request, ["field_admin", "admin3"]);
  const term = String(request.data?.term || "").trim();
  if (term.length > 20) throw new HttpsError("invalid-argument", "이름 또는 학번을 확인하세요.");
  let recipients = db.collection("users").where("status", "==", "active");
  if (term) recipients = recipients.where(/^\d+$/.test(term) ? "studentId" : "name", "==", term);
  const snapshot = await recipients.select("uid", "name", "studentId", "role", "systemMerchant").get();
  const users = snapshot.docs.filter(doc => !doc.get("systemMerchant") && canCreditRole(actor.role, doc.get("role")))
    .map(doc => ({ id: doc.get("uid") || doc.id, name: doc.get("name") || "", studentId: doc.get("studentId") || "" }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko") || a.studentId.localeCompare(b.studentId));
  return { users };
});

export const adjustUserBalance = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const uid = String(request.data?.uid || "").trim(), amount = positiveInteger(request.data?.amount, "충전 금액"), memo = String(request.data?.memo || "").trim().slice(0, 80);
  if (!uid) throw new HttpsError("invalid-argument", "충전 대상을 선택해 주세요.");
  const operationId = request.data?.operationId;
  if (typeof operationId !== "string" || !/^[a-f0-9-]{36}$/i.test(operationId)) throw new HttpsError("invalid-argument","충전 화면을 새로고침하세요.");
  const transactionRef = db.collection("bank/ledger/transactions").doc("adjust-"+sha256(request.auth.uid+"/"+operationId));
  return db.runTransaction(async (tx) => {
    const targetRef = await profileRef(db, uid, tx);
    const [actorSnap, targetSnap, configSnap] = await Promise.all([
      readProfile(db, request.auth.uid, tx), tx.get(targetRef), tx.get(db.doc("info/site")),
    ]);
    const actor = actorSnap.data();
    if (actor?.status !== "active" || !creditOperatorRoles.includes(normalizeRole(actor.role))) {
      throw new HttpsError("permission-denied", "충전 권한이 없습니다.");
    }
    const prior = await tx.get(transactionRef);
    if (prior.exists) {
      const saved = prior.data();
      if (saved.uid !== uid || saved.amount !== amount || saved.memo !== memo) throw new HttpsError("failed-precondition","이 요청은 다른 충전에 사용되었습니다.");
      return {ok:true, transactionId:transactionRef.id};
    }
    if (!targetSnap.exists || targetSnap.data().status !== "active") throw new HttpsError("not-found", "충전할 수 없는 계정입니다.");
    const config = configSnap.exists ? configSnap.data() : {};
    if (config.topupEnabled === false || amount > Number(config.maxTopupAmount || 50000)) throw new HttpsError("failed-precondition", "현재 허용되지 않는 충전 금액입니다.");
    const targetRole = targetSnap.data().role;
    if (targetSnap.data().systemMerchant || !canCreditRole(actor.role, targetRole)) throw new HttpsError("permission-denied", "이 등급의 계정에는 충전할 수 없습니다.");
    tx.update(targetRef, { balance: Number(targetSnap.data().balance || 0) + amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { type: "adjustment", uid, amount, memo, participantUids: [uid], processedBy: request.auth.uid, createdAt: FieldValue.serverTimestamp() });
    return { ok: true, transactionId: transactionRef.id };
  });
});

export const retryPaymentCallback = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, secrets: [reservationPaymentSecret] }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1"]);
  const type = request.data?.type === "external" ? "external" : "reservation";
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!checkoutId) throw new HttpsError("invalid-argument", "결제 식별자를 입력해 주세요.");
  const collectionName = type === "external" ? "externalCheckouts" : "reservationCheckouts";
  const checkoutRef = db.doc(`bank/checkout/${collectionName}/${checkoutId}`), snapshot = await checkoutRef.get();
  if (!snapshot.exists || snapshot.data().status !== "paid") throw new HttpsError("not-found", "재전송할 완료 결제를 찾을 수 없습니다.");
  const delivered = type === "external" ? await deliverExternalCallback(checkoutRef) : await deliverReservationCallback(checkoutRef);
  if (!delivered) throw new HttpsError("unavailable", "콜백 재전송에 실패했거나 다른 작업이 전송 중입니다.");
  return { ok: true, callbackState: "delivered" };
});

// Festival map data is separate from payment and legacy reservation records.
export const listFestivalBooths = onCall({ region: REGION, enforceAppCheck: true }, async () => {
  const [snapshot, config] = await Promise.all([db.collection('info/booths/items').limit(300).get(), db.doc('info/site').get()]);
  const festivalName = String(config.data()?.festivalName || '').trim() || '복성고 축제은행';
  return { festivalName, categories: festivalCategories, booths: snapshot.docs.filter(doc => doc.data().visible === true).map(doc => {
    const b = doc.data();
    return { id: doc.id, shortcutUrl: b.shortcutUrl || "", category: publicBoothCategory(b.category), roomId: b.roomId, floor: b.floor, name: b.name, description: b.description, products: b.products, breakActive: b.breakActive === true || b.breakUntil > Date.now() };
  }) };
});
export const listManagedFestivalBooths = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  const profile = await requireActiveRole(request, boothManagementRoles);
  const admin = profile.role === 'admin1';
  const query = admin ? db.collection('info/booths/items') : db.collection('info/booths/items').where('managerUids', 'array-contains', request.auth.uid);
  const snapshot = await query.limit(300).get();
  if (!admin && (!profile.boothSession || profile.boothSession.authTime !== request.auth.token.auth_time)) throw new HttpsError('permission-denied', '부스 담당자 모드가 필요합니다.');
  if (!admin && snapshot.empty) throw new HttpsError('permission-denied', '배정된 부스가 없습니다.');
  return { admin, categories: festivalCategories, booths: snapshot.docs.filter(doc => admin || doc.id === profile.boothSession.boothId).map(doc => ({ id: doc.id, ...doc.data(), category:publicBoothCategory(doc.get('category')), updatedAt: undefined })) };
});
export const setFestivalBoothManager = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ['admin1']);
  const requestedId = String(request.data?.boothId || '').trim();
  const uid = String(request.data?.uid || '').trim();
  const assigned = request.data?.assigned;
  const place = request.data?.location;
  if ((requestedId && !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(requestedId)) ||
      (!requestedId && !(place && assigned === true)) || !uid || uid.length > 128 || uid.includes('/') || typeof assigned !== 'boolean') {
    throw new HttpsError('invalid-argument', '부스와 담당자 정보를 확인하세요.');
  }
  const classroom = /^class-([1-3])-([1-8])$/.exec(requestedId);
  let newRoom;
  if (place && assigned) {
    const {roomId, floor, name} = place;
    if (typeof roomId !== 'string' || !Number.isInteger(floor) || typeof name !== 'string' || !name.trim() || name.length > 60) {
      throw new HttpsError('invalid-argument', '지도 위치를 확인하세요.');
    }
    newRoom = {roomId,floor,name:name.trim()+' 부스'};
  } else if (request.data?.createClassBooth === true && assigned && classroom) {
    const [, grade, number] = classroom;
    newRoom = {roomId:`c${grade}-${number}`,floor:Number(grade)+1,name:`${grade}학년 ${number}반 부스`};
  }
  const booths = db.collection('info/booths/items');
  return db.runTransaction(async tx => {
    const userRef = await profileRef(db, uid, tx);
    let boothRef;
    if (newRoom) {
      const generatedId = boothProfileId(newRoom);
      const {roomId,floor} = newRoom;
      const legacyId = /^c[1-3]-[1-8]$/.test(roomId) ? 'class-'+roomId.slice(1) : `room-${floor}-${roomId}`;
      if (requestedId && requestedId !== generatedId && requestedId !== legacyId) {
        throw new HttpsError('invalid-argument', '부스 ID는 선택한 장소에서 자동으로 정해집니다.');
      }
      const existing = await tx.get(booths.where('floor','==',floor).where('roomId','==',roomId));
      if (existing.size > 1) throw new HttpsError('failed-precondition', '이 장소에 등록된 부스 중 하나를 선택하세요.');
      boothRef = existing.docs[0]?.ref || booths.doc(generatedId);
    } else boothRef = booths.doc(requestedId);
    const boothId = boothRef.id;
    const [booth, user] = await tx.getAll(boothRef,userRef);
    if (!booth.exists && !newRoom) throw new HttpsError('not-found', '부스를 찾을 수 없습니다.');
    if (!assigned && user.data()?.boothSession?.boothId === boothId) {
      tx.update(userRef, {boothSession:FieldValue.delete(),boothChallenge:FieldValue.delete()});
    }
    if (assigned && (!user.exists || user.data().status !== 'active' || normalizeRole(user.data().role) !== 'booth_rep')) {
      throw new HttpsError('failed-precondition', '활성 상태의 부스 대표 계정만 부스 담당자로 지정할 수 있습니다.');
    }
    const before = Array.isArray(booth.data()?.managerUids) ? booth.data().managerUids : [];
    const after = assigned ? [...new Set([...before, uid])] : before.filter(id => id !== uid);
    if (after.length > 20) throw new HttpsError('failed-precondition', '부스 담당자는 최대 20명입니다.');
    const assignment = { managerUids: after, adminChangeAt:FieldValue.serverTimestamp(), updatedBy:request.auth.uid, updatedAt: FieldValue.serverTimestamp() };
    if (booth.exists) {
      if (newRoom && (booth.data().roomId !== newRoom.roomId || booth.data().floor !== newRoom.floor)) throw new HttpsError('already-exists', '이 ID는 다른 위치의 부스에서 사용 중입니다.');
      tx.update(boothRef, assignment);
    } else {
      tx.create(boothRef, { ...assignment, ...newRoom, visible: false, description: '', products: [], breakActive: false });
    }
    return { ok: true, boothId, managerUids: after };
  });
});
export const saveFestivalBooth = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  const profile = await requireActiveRole(request, boothManagementRoles);
  const admin = profile.role === 'admin1';
  const input = request.data || {}, requestedId = String(input.id || '').trim();
  if ((requestedId && !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(requestedId)) || (!requestedId && !admin)) throw new HttpsError('invalid-argument', '올바른 부스 ID를 입력하세요.');
  const name = String(input.name || '').trim(), description = String(input.description || '').trim();
  if (!name || name.length > 60 || description.length > 500 || !Array.isArray(input.products) || input.products.length > 30) throw new HttpsError('invalid-argument', '부스 정보나 상품 개수를 확인하세요.');
  if (input.batchSize !== undefined && (!Number.isSafeInteger(input.batchSize) || input.batchSize < 1)) {
    throw new HttpsError('invalid-argument', '한 번에 처리하는 팀 수는 1 이상의 정수로 입력하세요.');
  }
  // Older clients omit category when editing another field.
  const category = input.category;
  if (category !== undefined && category !== '' && !festivalCategories.includes(category)) {
    throw new HttpsError('invalid-argument', '목록에서 부스 카테고리를 선택하세요.');
  }
  let shortcutUrl;
  if (input.shortcutUrl !== undefined) {
    if (typeof input.shortcutUrl !== 'string' || input.shortcutUrl.length > 2048) {
      throw new HttpsError('invalid-argument', '부스 바로가기 주소를 확인하세요.');
    }
    shortcutUrl = input.shortcutUrl.trim();
    if (shortcutUrl) shortcutUrl = safeHttpsUrl(shortcutUrl, '부스 바로가기');
  }
  const products = input.products.map(item => {
    const productName = String(item?.name || '').trim(), price = Number(item?.price), productDescription = String(item?.description || '').trim();
    if (!productName || productName.length > 60 || !Number.isSafeInteger(price) || price < 0 || price > 1000000 || productDescription.length > 200) throw new HttpsError('invalid-argument', '상품 이름과 가격을 확인하세요.');
    return { name: productName, price, description: productDescription };
  });
  const booths = db.collection('info/booths/items');
  const roomId = String(input.roomId || '').trim(), floor = Number(input.floor);
  const location = {roomId,floor};
  const id = requestedId || boothProfileId(location);
  const ref = booths.doc(id);
  await db.runTransaction(async tx => {
    const current = await tx.get(ref), old = current.data();
    if (!admin) {
      const actor = (await readProfile(db, request.auth.uid, tx)).data();
      if (actor?.status !== 'active' || normalizeRole(actor.role) !== 'booth_rep' || actor.boothSession?.boothId !== id || actor.boothSession.authTime !== request.auth.token.auth_time) throw new HttpsError('permission-denied', '담당 부스 모드가 필요합니다.');
    }
    if (!admin && (!current.exists || !Array.isArray(old.managerUids) || !old.managerUids.includes(request.auth.uid))) throw new HttpsError('permission-denied', '배정된 부스만 수정할 수 있습니다.');
    if (!current.exists && requestedId && requestedId !== boothProfileId(location)) {
      throw new HttpsError('invalid-argument','부스 ID는 선택한 장소에서 자동으로 정해집니다.');
    }
    if (current.exists && !requestedId) throw new HttpsError('already-exists','이 장소에 이미 부스가 있습니다. 기존 부스를 수정하세요.');
    let settings = {};
    if (admin) {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(roomId) || !Number.isInteger(floor) || floor < 1 || floor > 5) throw new HttpsError('invalid-argument', '위치 또는 담당자 정보를 확인하세요.');
      settings = { ...location, visible: input.visible === true };
      if (roomId !== old?.roomId || floor !== old?.floor) {
        const locationId = boothProfileId(location);
        if (old && /^booth-\d{3,4}$/.test(id) && id !== locationId) {
          throw new HttpsError('failed-precondition','장소로 발급된 부스 ID는 이동할 수 없습니다.');
        }
        const existing = await tx.get(booths.where('floor','==',floor).where('roomId','==',roomId));
        if (existing.docs.some(booth=>booth.id !== id)) throw new HttpsError('already-exists','이 장소에 이미 부스가 있습니다.');
        if (old?.merchantUid) await assignSettlement(tx, db, ref, {...old,...location});
      }
    }
    if (input.acceptIssuedQr !== undefined) {
      if (typeof input.acceptIssuedQr !== 'boolean') throw new HttpsError('invalid-argument','기존 QR 접수 여부를 선택하세요.');
      settings.acceptIssuedQr = input.acceptIssuedQr;
    }
    if (shortcutUrl !== undefined) settings.shortcutUrl = shortcutUrl;
    if (input.batchSize !== undefined) settings.batchSize = input.batchSize;
    if (category !== undefined) {
      const selected = publicBoothCategory(category);
      // Keep historical categories for existing bingo cards until the booth changes category.
      settings.category = old?.category && publicBoothCategory(old.category) === selected ? old.category : selected;
    }
    const storedProducts = products.map(p => ({ ...p, soldOut: old?.products?.find(item => item.name === p.name)?.soldOut === true }));
    tx.set(ref, { ...settings, name, description, products: storedProducts, breakActive: input.breakActive === true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  return { ok: true, boothId:id };
});
export { archiveFinishedTickets } from './ticket-archive.js';
export { festivalDesk } from './festival-desk.js';

export { waitAlertSettings, classWaitChanged, boothBatchSizeChanged, councilWaitChanged, waitPreferencesChanged, sendWaitPush, notifyBoothRefund } from './wait-alerts.js';

export {auditBankWrites} from './activity-audit.js';

export const listActivityLogs = onCall({region:REGION,enforceAppCheck:true},async request=>{
  await requireActiveRole(request,['admin1']);
  const category=request.data?.category;
  if (!['operations','transactions','reservations'].includes(category)) throw new HttpsError('invalid-argument','로그 종류를 선택하세요.');
  const result=await rtdb.ref('audit/'+category+'/entries').orderByKey().limitToLast(50).get();
  await recordAuditRead(request.auth.uid,category);
  const rows=[];
  result.forEach(child=>{rows.push({id:child.key,...child.val()});});
  return {rows:rows.reverse()};
});

async function recordAuditRead(uid,collection) {
  const at=Date.now();
  await rtdb.ref('audit/operations/entries/'+at+'-'+crypto.randomUUID()).set(await withAuditDetails(db,{at,action:'audit_read',actorUid:uid,collection}));
}

// ── 학생회를 찾아라 빙고 ─────────────────────────────────────────────
// 빙고판: bingo/state/boards/{uid} (본인만 읽기). 임원 상태: bingo/state/officers/{uid} (서버만).
// 부스 칸은 결제 기록, 학생회 부스 칸은 예약 수령 기록으로 자동 체크하고, 학생회 칸만 임원 QR로 찍는다.
const bingoBoardRef = (uid) => db.doc(`bingo/state/boards/${uid}`);
const bingoOfficerRef = (uid) => db.doc(`bingo/state/officers/${uid}`);
const BINGO_PAYMENT_TYPES = ["payment", "external_payment"];

async function requireBingoOpen() {
  const config = (await db.doc("info/site").get()).data() || {};
  if (config.bingoEnabled === false) throw new HttpsError("failed-precondition", "지금은 빙고 이벤트를 하지 않아요.");
}

function bingoView(board) {
  const done = board.done || {};
  return {
    cells: board.cells.map((cell) => ({ ...refreshCharacterCell(cell), done: !!done[cell.id] })),
    ...boardSummary(board.cells, done),
    next: nearestLine(board.cells, done),
  };
}

function applyBingoMarks(board, cellIds, source) {
  const done = { ...(board.done || {}) };
  const newly = cellIds.filter((id) => !done[id]);
  newly.forEach((id) => { done[id] = { at: Date.now(), source }; });
  return { done, newly, summary: boardSummary(board.cells, done) };
}

async function bingoBoothsByMerchant() {
  const snapshot = await db.collection("info/booths/items").limit(300).get();
  const map = new Map();
  snapshot.docs.forEach((doc) => { const booth = doc.data(); if (booth.merchantUid) map.set(booth.merchantUid, booth); });
  return map;
}

// 처음 열 때 판을 만들고, 그전에 이미 한 결제·수령도 반영한다.
async function createBingoBoard(uid, profile) {
  const booths = await bingoBoothsByMerchant();
  const cells = createBoardCells([...booths.values()]);
  const [payments, tickets, archives] = await Promise.all([
    db.collection("bank/ledger/transactions").where("payerUid", "==", uid).limit(300).get(),
    db.collection("reservation/council/tickets").where("customerUid", "==", uid).limit(50).get(),
    db.doc(`bingo/state/pickups/${uid}`).get(),
  ]);
  let done = {};
  for (const doc of payments.docs) {
    const tx = doc.data();
    if (!BINGO_PAYMENT_TYPES.includes(tx.type) || tx.cancelled === true || tx.status === "cancelled") continue;
    const ids = matchingBoothCells(cells, done, booths.get(tx.boothUid)).map((cell) => cell.id);
    done = applyBingoMarks({ cells, done }, ids, `transaction:${doc.id}`).done;
  }
  if (archives.exists || tickets.docs.some((doc) => doc.get("currentStatus") === "picked_up")) {
    done = applyBingoMarks({ cells, done }, ["council-booth"], "reservation").done;
  }
  return {
    uid, name: String(profile.name || "").slice(0, 40), studentId: String(profile.studentId || "").slice(0, 20),
    cells, done, ...boardSummary(cells, done), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
}

export const getBingoBoard = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  const profile = await requireActiveRole(request, paymentRoles);
  await requireBingoOpen();
  const ref = bingoBoardRef(request.auth.uid);
  const existing = await ref.get();
  if (existing.exists) return { board: bingoView(existing.data()) };
  const created = await createBingoBoard(request.auth.uid, profile);
  const board = await db.runTransaction(async (tx) => {
    const again = await tx.get(ref);
    if (again.exists) return again.data();
    tx.create(ref, created);
    return created;
  });
  return { board: bingoView(board) };
});

// 판이 있는 학생만 갱신한다. 판이 없으면 처음 열 때 기록을 모아 반영한다.
async function markBingoCells(uid, pickCells, source) {
  const ref = bingoBoardRef(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const board = snap.data();
    const ids = pickCells(board).map((cell) => cell.id);
    const { done, newly, summary } = applyBingoMarks(board, ids, source);
    if (!newly.length) return;
    tx.update(ref, { done, ...summary, updatedAt: FieldValue.serverTimestamp() });
  });
}

export const markBingoFromTransaction = onDocumentCreated({
  region: REGION, document: "bank/ledger/transactions/{transactionId}", retry: true,
}, async (event) => {
  const tx = event.data?.data();
  if (!tx || !BINGO_PAYMENT_TYPES.includes(tx.type) || !tx.payerUid || !tx.boothUid) return;
  const booth = await db.collection("info/booths/items").where("merchantUid", "==", tx.boothUid).limit(1).get();
  if (booth.empty) return;
  await markBingoCells(tx.payerUid, (board) => matchingBoothCells(board.cells, board.done, booth.docs[0].data()), `transaction:${event.params.transactionId}`);
});

export const markBingoFromPickup = onDocumentCreated({
  region: REGION, document: "reservation/council/pickupArchives/{reservationId}", retry: true,
}, async (event) => {
  let uid = event.data?.get("customerUid");
  if (!uid) uid = (await db.doc(`reservation/council/tickets/${event.params.reservationId}`).get()).get("customerUid");
  if (!uid) return;
  // 수령한 예약 문서는 곧 정리되므로, 판을 나중에 처음 열 때를 위해 수령 사실을 따로 남긴다.
  await db.doc(`bingo/state/pickups/${uid}`).set({ at: FieldValue.serverTimestamp() }, { merge: true });
  await markBingoCells(uid, (board) => board.cells.filter((cell) => cell.kind === "councilBooth"), `reservation:${event.params.reservationId}`);
});

async function bingoOfficerState(uid, officer) {
  const meets = bingoOfficerRef(uid).collection("meets");
  const [total, recent] = await Promise.all([
    meets.count().get(),
    meets.where("at", ">=", Timestamp.fromMillis(Date.now() - 30 * 60 * 1000)).count().get(),
  ]);
  const base = { character: officer?.character || "", team: officer?.team || "", active: officer?.active === true, meetCount: total.data().count, recentCount: recent.data().count, characters: BINGO_CHARACTERS };
  if (!base.active || !officer?.seed) return base;
  return { ...base, ...makeBingoToken(officer.seed, uid), serverNow: Date.now() };
}

// 임원 화면: 캐릭터·소속·활동 여부를 바꾸고, 30초마다 새 QR을 받는다.
export const getBingoOfficerQr = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, creditOperatorRoles);
  const snap = await bingoOfficerRef(request.auth.uid).get();
  return bingoOfficerState(request.auth.uid, snap.data());
});

export const setBingoOfficer = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  const profile = await requireActiveRole(request, creditOperatorRoles);
  const character = String(request.data?.character || "");
  const team = String(request.data?.team || "").trim().slice(0, 20);
  const active = request.data?.active === true;
  if (!Object.hasOwn(BINGO_CHARACTERS, character)) throw new HttpsError("invalid-argument", "캐릭터를 골라 주세요.");
  const ref = bingoOfficerRef(request.auth.uid);
  const previous = (await ref.get()).data() || {};
  // 끄거나 캐릭터를 바꾸면 비밀값을 새로 만들어 예전 QR 사진을 못 쓰게 한다.
  const keepSeed = previous.seed && previous.active && active && previous.character === character;
  const next = { character, team, active, name: String(profile.name || "").slice(0, 40), seed: keepSeed ? previous.seed : crypto.randomBytes(32).toString("base64"), updatedAt: FieldValue.serverTimestamp() };
  await ref.set(next, { merge: true });
  return bingoOfficerState(request.auth.uid, next);
});

export const claimBingoOfficer = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, paymentRoles);
  await requireBingoOpen();
  const parsed = parseBingoToken(request.data?.token);
  if (!parsed) throw new HttpsError("invalid-argument", "학생회 QR이 아니에요.");
  if (parsed.uid === request.auth.uid) throw new HttpsError("failed-precondition", "내 QR은 찍을 수 없어요.");
  const officerSnap = await bingoOfficerRef(parsed.uid).get();
  const officer = officerSnap.data();
  if (!officer?.active) throw new HttpsError("failed-precondition", "지금은 쉬는 중인 임원이에요.");
  if (!verifyBingoToken(officer.seed, parsed)) throw new HttpsError("deadline-exceeded", "QR이 만료되었어요. 임원에게 새 QR을 보여 달라고 해 주세요.");
  const character = BINGO_CHARACTERS[officer.character];
  if (!character) throw new HttpsError("failed-precondition", "임원 캐릭터를 확인할 수 없어요.");
  // 판이 아직 없으면 먼저 만든다.
  const ref = bingoBoardRef(request.auth.uid);
  if (!(await ref.get()).exists) {
    const profile = (await readProfile(db, request.auth.uid)).data() || {};
    const created = await createBingoBoard(request.auth.uid, profile);
    await db.runTransaction(async (tx) => { if (!(await tx.get(ref)).exists) tx.create(ref, created); });
  }
  const meetRef = bingoOfficerRef(parsed.uid).collection("meets").doc(request.auth.uid);
  const result = await db.runTransaction(async (tx) => {
    const [boardSnap, meetSnap] = await Promise.all([tx.get(ref), tx.get(meetRef)]);
    const board = boardSnap.data();
    const cell = board.cells.find((item) => item.character === officer.character);
    const { done, newly, summary } = applyBingoMarks(board, cell ? [cell.id] : [], `officer:${parsed.uid}`);
    if (newly.length) tx.update(ref, { done, ...summary, updatedAt: FieldValue.serverTimestamp() });
    if (!meetSnap.exists) tx.create(meetRef, { at: FieldValue.serverTimestamp() });
    return { alreadyDone: !newly.length, board: bingoView({ ...board, done }) };
  });
  return { ...result, character: officer.character, characterName: character.name, emoji: character.emoji, team: officer.team || "" };
});

// 추첨용 응모 명단(1급 관리자).
export const listBingoEntrants = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, ["admin1"]);
  const snapshot = await db.collection("bingo/state/boards").where("tickets", ">", 0).limit(2000).get();
  const rows = snapshot.docs.map((doc) => {
    const board = doc.data();
    return { uid: doc.id, name: board.name || "", studentId: board.studentId || "", lines: board.lines || 0, tickets: ticketsFor(board.lines || 0, board.complete === true), complete: board.complete === true };
  }).sort((a, b) => b.tickets - a.tickets || String(a.studentId).localeCompare(String(b.studentId)));
  return { rows, totalTickets: rows.reduce((sum, row) => sum + row.tickets, 0), completeCount: rows.filter((row) => row.complete).length };
});

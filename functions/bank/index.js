import { nameParts } from './member-search.js';
// Set global options before any transitive import can register a function.
import './runtime.js';
import {windowRef} from './error-window.js';
import {onValueCreated} from 'firebase-functions/v2/database';
import {manageIncidents,notifyIncident,tryIncident} from './incidents.js';
import { groupedReads, retryRefunds } from './refund-queue.js';
import {operationalCall,reserveScan,checkServiceHealth,recordClientIssues,serviceReport} from './service-health.js';
import {scanLedger} from './reconciliation.js';
import {accessIdentity} from './access-identity.js';
import {exportRecords,readAuditRows} from './export-records.js';
import { getFunctions } from 'firebase-admin/functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { beforeUserSignedIn } from 'firebase-functions/v2/identity';
import { lockExposed, registerKey, startKey, verifyKey } from './passkeys.js';
import { grantRef, paymentSecurity, requireApproval } from './payment-security.js';
import { checkLoginStatus, checkSession } from './operator-auth.js';
import {catalogProducts,legacyMatch,priceLine,normalizeOptionGroups,saveProducts} from './booth-products.js';
import {inboxRef,ledgerNotice} from './inbox.js';
import {heartbeat,legacyNotification,deviceStatus,checkCollectorHealth,resumeCollectors} from './collector-health.js';
import {alertAdministrators,notifyPersonal,notifyTopupExpiry,topupNotice,notifyOperations} from './wait-alerts.js';
import {inOrder} from './admission.js';
import { collectorAccounts, registerDevice } from "./collector-registration.js";
import net from "node:net";
import {cancelWithdrawalReservations} from './withdrawal.js';
import {withAuditDetails} from './audit-details.js';
import {festivalCategories, publicBoothCategory} from './booth-categories.js';
import {assignSettlement, boothProfileId, isSharedBoothRoom} from './booth-settlement.js';
import { assertProfileOwner, readProfile, readProfiles, routeRef, profileId, relocateProfile } from './profile-path.js';
import { onInit } from 'firebase-functions/v2';
import {planMissedRefunds, rejectMissedRefund, pickupRefundUntil} from './no-show.js';
import { classStates, reservationCode, createBookingTicket, joinBooth, reconcileBoothRefund } from './booth-wait.js';
import { isRootUid, hasBoothSession, normalizeRole, paymentRoles, autoTopupRoles, bingoOperatorRoles, creditOperatorRoles, canCreditRole, isProtectedAccount, councilCatalogBooths, councilStaffRoles, donationOperatorRoles, collectorRoles } from "./bank-roles.js";
import crypto from "node:crypto";
import { getApp, initializeApp } from "firebase-admin/app";
import { assessPassword } from './password-defense.js';
import { getFirestore, FieldPath, FieldValue, Timestamp, AggregateField } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onCall } from './verified-call.js';
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated, onDocumentUpdated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { recordPaymentAudit } from "./payment-audit.js";
import {donationSettings,donationFundReport,submitDonation} from './onsite-donation.js';
import { BINGO_BOARD_VERSION, BINGO_CHARACTERS, BINGO_SPOT_KEYS, boardSummary, ticketsFor, refreshCell, createBoardCells, makeBingoToken, matchingBoothCells, nearestLine, parseBingoToken, verifyBingoToken } from "./bingo-board.js";

// Firebase CLI의 배포 전 코드 분석과 Cloud Functions 런타임 모두에서 RTDB를
// 같은 프로젝트로 초기화한다. URL이 없으면 모듈을 불러오는 단계에서 배포가 중단된다.
const demoProject = process.env.GCLOUD_PROJECT?.startsWith('demo-') && process.env.GCLOUD_PROJECT;
initializeApp({ databaseURL: demoProject ? `https://${demoProject}-default-rtdb.firebaseio.com` :
  "https://hs-bokseong-default-rtdb.asia-southeast1.firebasedatabase.app" });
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
export const validateFestivalSignIn = beforeUserSignedIn({region: REGION}, async event => {
  const uid = event.data?.uid;
  if (!uid) throw new HttpsError('permission-denied', '계정을 확인할 수 없습니다.');
  const profile = (await readProfile(db,uid)).data();
  checkLoginStatus(profile);
});

const pinKey = defineSecret('PAYMENT_PIN_KEY');
export const accountPasskey = onCall({
  region:REGION,enforceAppCheck:true,consumeAppCheckToken:true,maxInstances:6
}, async request=>{
  rejectReplayedAppCheck(request);
  const {auth,data}=request;
  if (data?.action==='startLogin') return startKey(db,null,'login');
  if (data?.action==='login') return verifyKey(db,null,data,'login');
  requireSignedIn(request);
  if (data?.action==='exposure') return lockExposed(db,auth);
  if (data?.action==='startRegistration') return startKey(db,auth,'register');
  if (data?.action==='register') return registerKey(db,auth,data);
  throw new HttpsError('invalid-argument','지원하지 않는 인증 요청입니다.');
});

export const paymentVerification = onCall({
  region:REGION,enforceAppCheck:true,consumeAppCheckToken:true,secrets:[pinKey]
}, async request=>{
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  return paymentSecurity(db,request.auth,request.data,Buffer.from(pinKey.value(),'base64'));
});

// Before sign-in there is no Firebase user yet. Require a one-use App Check token.
export const checkPasswordExposure = onCall({
  region: REGION, enforceAppCheck: true, consumeAppCheckToken: true,
  timeoutSeconds: 15, maxInstances: 4, concurrency: 40
}, async request => {
  rejectReplayedAppCheck(request);
  if (!request.app?.appId) throw new HttpsError('unauthenticated','앱 확인이 필요합니다.');
  if (demoProject || process.env.FUNCTIONS_EMULATOR)
    throw new HttpsError('unavailable','로컬 시험에서는 외부 유출 검사를 호출하지 않습니다.');
  return assessPassword(request.data, process.env.GCLOUD_PROJECT, getApp().options.credential);
});

export const logPaymentTransaction = onDocumentCreated({
  region: REGION, document: "bank/ledger/transactions/{transactionId}", retry: true,
}, async event => {
  await recordPaymentAudit(event.data, db, rtdb);
  await ledgerNotice(db,event.data,notifyPersonal);
});
const ORDER_TTL_MS = 3 * 60 * 1000;
const TOPUP_EXTENSION_MS = 2 * 60 * 1000;
const TOPUP_QUEUE_TTL_MS = 10 * 60 * 1000;
const NOTIFICATION_CLOCK_SKEW_MS = 2 * 60 * 1000;
const CALLBACK_RETRY_MAX_DELAY_MS = 60 * 60 * 1000;
const CALLBACK_LEASE_MS = 30 * 1000;
const MAX_NOTIFICATION_AGE_MS = 4 * 60 * 60 * 1000;
const RESERVATION_CHECKOUT_TTL_MS = 5 * 60 * 1000;
const RESERVATION_MERCHANT_UID = "reservation-system";
const RESERVATION_CALLBACK_URL = "https://asia-northeast3-hs-bokseong.cloudfunctions.net/confirmBankPayment";
const collectorRuntime = 'festival-collector@hs-bokseong.iam.gserviceaccount.com';
const paymentRuntime = 'festival-payments@hs-bokseong.iam.gserviceaccount.com';
const reservationPaymentSecret = defineSecret("RESERVATION_PAYMENT_SHARED_SECRET");

function requireSignedIn(request) { if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다."); }
function rejectReplayedAppCheck(request) {
  if (request.app?.alreadyConsumed) {
    throw new HttpsError("unauthenticated", "이미 사용된 보안 토큰입니다. 화면을 새로고침한 뒤 다시 시도해 주세요.");
  }
}
const boothManagementRoles = ["admin1", ...councilStaffRoles, "booth_rep"];
async function requireActiveRole(request, acceptedRoles, tx) {
  requireSignedIn(request);
  const profile = await readProfile(db, request.auth.uid, tx);
  if (!profile.exists || profile.get("systemMerchant") || normalizeRole(profile.get("role")) === "shop" || profile.data().status !== "active" || !acceptedRoles.includes(normalizeRole(profile.data().role))) {
    throw new HttpsError("permission-denied", "이 작업을 수행할 권한이 없습니다.", {reason:"account_ineligible"});
  }
  const value = profile.data();
  checkSession(value,request.auth);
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
  if (!/^\d{4}$/.test(studentId)) throw new HttpsError("invalid-argument", "학번은 숫자 4자리로 입력해 주세요.");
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
// Share a single read timestamp for a burst of first views. Never cache balances,
// accept a client-supplied target, or send the other participants' snapshots.
let initialReads=[];
// Per-instance pressure hint only. Never share member data or rely on this for access.
let pendingInitialViews = 0;
let peakInitialViews = 0;
async function readInitialViews(batch) {
  // The last requests to complete can be part of the same login burst.
  const busyAtStart = pendingInitialViews >= 64;
  try {
    const {site,profiles}=await db.runTransaction(async tx=>{
      const uids=[...new Set(batch.map(entry=>entry.auth.uid))];
      const includeSite=batch.some(entry=>entry.includeSite);
      const routes=await tx.getAll(...uids.map(uid=>routeRef(db,uid)),...(includeSite?[db.doc('info/site')]:[]));
      const site=includeSite ? routes.pop() : null;
      const ids=routes.map((route,i)=>route.get('profileId') || uids[i]);
      const docs=await tx.getAll(...[...new Set(ids)].map(id=>db.collection('users').doc(id)));
      const byId=new Map(docs.map(doc=>[doc.id,doc]));
      return {site:site?.data() ?? null,profiles:new Map(uids.map((uid,i)=>[uid,byId.get(ids[i])]))};
    },{readOnly:true});
    const connectionBurst = busyAtStart || pendingInitialViews >= 64;
    const moderateBurst = connectionBurst && peakInitialViews <= 128;
    for (const {auth,balanceOnly,resolve,reject} of batch) {
      try {
        const profile=profiles.get(auth.uid);
        const member=profile?.data();
        if (member?.status!=='active' || member.systemMerchant || member.withdrawalId != null ||
            (member.uid ?? profile.id)!==auth.uid) {
          resolve(null);
          continue;
        }
        checkSession(member,auth);
        if (balanceOnly) {
          const {balance,balanceVersion=0,lastTransactionId=null}=member;
          resolve({profileId:profile.id,wallet:{uid:auth.uid,balance,balanceVersion,lastTransactionId}});
        } else resolve({profileId:profile.id,member,site,connectionBurst,moderateBurst});
      } catch(error) { reject(error); }
    }
  } catch(error) { for (const entry of batch) entry.reject(error); }
  finally {
    pendingInitialViews -= batch.length;
    if (!pendingInitialViews) peakInitialViews = 0;
  }
}

// Only use verified account fields and the server-observed address.
async function recordWebAccess(auth,member) {
  const token=auth.token, provider=token.firebase?.sign_in_provider;
  const method=provider==='custom' && token.passkeyLogin ? 'passkey' :
    ['password','google.com','github.com'].includes(provider) ? provider : 'other';
  const role=normalizeRole(member.role);
  const accessRole=paymentRoles.includes(role) || role==='deposit_checker' ? role : 'other';
  const at=Date.now();
  try {
    const key=at+'-'+crypto.randomUUID();
    const identity=accessIdentity(auth,member);
    await rtdb.ref('audit/access').update({
      ['entries/'+key]:{at,action:'web_access',collection:'web',accessRole,method},
      ['identities/'+key]:identity
    });
  } catch { logger.warn('web access log write failed'); }
}

export const initialMemberView = onCall({region:REGION,enforceAppCheck:true},request=>{
  requireSignedIn(request);
  const access=request.data?.webAccess===true;
  const accessOnly=access && request.data.accessOnly===true;
  const balanceOnly=request.data?.balanceOnly===true;
  const view = new Promise((resolve,reject)=>{
    pendingInitialViews++;
    peakInitialViews = Math.max(peakInitialViews, pendingInitialViews);
    const batch=initialReads;
    batch.push({auth:request.auth,balanceOnly,includeSite:!balanceOnly && !accessOnly,resolve,reject});
    if (batch.length===1) setImmediate(()=>{
      if (initialReads===batch) initialReads=[];
      void readInitialViews(batch);
    });
    if (batch.length===32) initialReads=[];
  });
  if (balanceOnly || (!access && !request.data?.appCheckIssues)) return view;
  return view.then(async result => {
    if (!result?.member || result.member.status !== "active") return result;
    let timer;
    try {
      const issues=request.data.appCheckIssues;
      const completed = await Promise.race([
        Promise.all([
          issues ? recordClientIssues(request.auth.uid,issues).catch(()=>false) : false,
          access ? recordWebAccess(request.auth,result.member) : null
        ]),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),250);})
      ]);
      if(accessOnly) return {ok:true};
      return issues ? {...result,issuesAccepted:completed?.[0]===true} : result;
    } finally { clearTimeout(timer); }
  });
});

// 학생 식별번호는 Admin SDK 트랜잭션에서만 등록한다. 레지스트리와 기존 사용자
// 조회를 함께 확인해 동시 가입과 과거 계정 모두에서 중복 학번을 막는다.
export const provisionUserProfile = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  requireSignedIn(request);
  if (request.data?.bootstrapRoot === true) {
    const {uid, token} = request.auth;
    if (!(await isRootUid(uid)) || token.email_verified !== true)
      throw new HttpsError('permission-denied', '관리자 계정이 아닙니다.');
    return db.runTransaction(async tx => {
      if ((await readProfile(db, uid, tx)).exists) return {state:'existing'};
      const profile = {uid, role:'admin1', studentId:'ADMIN', status:'active', balance:0,
        name:token.name || '최상위 관리자', createdAt:FieldValue.serverTimestamp(), updatedAt:FieldValue.serverTimestamp()};
      profile.nameParts = nameParts(profile.name);
      const id = profileId(uid, profile);
      tx.create(db.collection('users').doc(id), profile);
      tx.set(routeRef(db, uid), {profileId:id});
      return {state:'created'};
    });
  }
  if (await isRootUid(request.auth.uid)) throw new HttpsError('permission-denied','최상위 관리자 전용 로그인으로 접속하세요.');
  const name = profileName(request.data?.name);
  const isTeacher = request.data?.isTeacher === true;
  const studentId = isTeacher ? "" : profileStudentId(request.data?.studentId);
  if (request.data?.termsAccepted !== true || request.data?.privacyAccepted !== true) {
    throw new HttpsError("failed-precondition", "이용약관과 개인정보 수집·이용에 동의해야 합니다.");
  }

  // Legacy profiles may predate the registry. Do the compatibility lookup
  // outside the write transaction. All current writers claim the same registry
  // document atomically, including student number changes.
  const legacy = isTeacher ? null : await db.collection("users")
    .where("studentId", "==", studentId).select("uid").limit(1).get();
  const result = await db.runTransaction(async (tx) => {
    const uid = request.auth.uid;
    const existing = await readProfile(db, uid, tx);
    const userRef = db.collection("users").doc(profileId(uid, {studentId, isTeacher}));
    if (existing.exists) return { state: "existing" };
    if (!isTeacher) {
      const registry = db.doc(`users/_directory/studentIds/${studentId}`);
      const [registered, target] = await tx.getAll(registry, userRef);
      if ((registered.exists && registered.get("uid") !== uid) || target.exists || !legacy.empty) {
        throw new HttpsError("already-exists", "이미 등록된 학번입니다. 다른 학번을 입력해 주세요.");
      }
      if (!registered.exists) tx.create(registry, {uid: request.auth.uid, createdAt: FieldValue.serverTimestamp()});
    }
    tx.set(routeRef(db, uid), {profileId:userRef.id});
    tx.create(userRef, {
      uid, name, nameParts: nameParts(name),
      studentId,
      isTeacher,
      role: isTeacher ? "teacher" : "member",
      status: "active",
      balance: 0,
      termsAcceptedAt: FieldValue.serverTimestamp(),
      privacyAcceptedAt: FieldValue.serverTimestamp(),
      consentVersion: ["2026-12-28", "2026-12-26", "2026-12-22"].includes(request.data.consentVersion) ? request.data.consentVersion : "2026-12-03",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { state: "created" };
  });
  return { ...result, studentId };
});

// 회원 탈퇴는 프로필과 학번 레지스트리를 함께 삭제해 재가입 시 정상적으로 검증한다.
// Includes late alerts on expired/cancelled orders and legacy events without a review pointer.
async function requireSettledDeposits(tx, uid) {
  const orders = await tx.get(db.collection("bank/topup/topUpOrders").where("uid","==",uid));
  if (orders.docs.some(order=>order.get('status')==='pending')) {
    throw new HttpsError('failed-precondition','진행 중인 충전 신청을 먼저 확인하세요.',{withdrawalReason:'deposit_pending'});
  }
  const ids = orders.docs.map(order=>order.id);
  for (let i=0;i<ids.length;i+=30) {
    const events = await tx.get(db.collection("bank/topup/depositEvents").where("orderId","in",ids.slice(i,i+30)));
    if (events.docs.some(event=>event.get("state")==="review_required")) {
      throw new HttpsError('failed-precondition','검토 중인 입금이 있습니다. 담당자가 지급 또는 미지급 처리를 마친 뒤 탈퇴하세요.',{withdrawalReason:'deposit_review'});
    }
  }
}

export const deleteOwnProfile = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  try {
    const result=await withdrawAccount(request);
    if(result.state==='confirm_balance') logger.info('withdrawal_pending',{reason:'balance_consent'});
    return result;
  } catch(error) {
    // No email, UID, application payload, exception text or balance in this diagnostic.
    const reason=error.details?.balance!=null?'balance_consent':error.details?.withdrawalReason;
    const code=error instanceof HttpsError ? error.code : 'internal';
    logger.warn('withdrawal_rejected',{reason:reason || code,code});
    throw error;
  }
});

async function withdrawAccount(request) {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);

  const uid = request.auth.uid;
  const authTime = request.auth.token.auth_time;
  if (!Number.isInteger(authTime) || Date.now()/1000 - authTime > 300) {
    throw new HttpsError('failed-precondition','탈퇴하려면 다시 본인 인증을 진행해 주세요.',{withdrawalReason:'reauth_required'});
  }
  const attempt = await db.runTransaction(async tx => {
    const profile = await readProfile(db, uid, tx);
    const user = profile.data();
    if (!user) return null;
    if (user.systemMerchant || normalizeRole(user.role) === 'shop') throw new HttpsError('permission-denied','정산 계정은 탈퇴할 수 없습니다.');
    if (await isRootUid(uid) || isProtectedAccount('',uid,user) || user.status !== 'active') throw new HttpsError('failed-precondition','이 계정은 탈퇴할 수 없습니다.',{withdrawalReason:'protected_or_inactive'});
    if (!user.withdrawalId) checkSession(user,request.auth);
    await requireSettledDeposits(tx, uid);
    const id = user.withdrawalId || crypto.randomUUID();
    if (!user.withdrawalId) {
      tx.update(profile.ref,{withdrawalId:id});
      tx.set(db.doc('reservation/council/bankAccess/'+uid),{withdrawalCheck:id},{merge:true});
    }
    return {id, studentId:user.studentId, name:user.name};
  });
  if (!attempt) return {state:'already_deleted'};
  try {
    await cancelWithdrawalReservations(db,uid,attempt);
    return await db.runTransaction(async tx => {
      const profile = await readProfile(db, uid, tx);
      const userRef = profile.ref;
      const [reversals,bookings,devices,councilTickets] = await Promise.all([
        tx.get(db.collection('bank/ledger/cancellationRequests').where('participantUids','array-contains',uid).where('status','in',['awaiting_consent','processing'])),
        tx.get(db.collectionGroup('tickets').where('uid','==',uid)),
        tx.get(db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid)),
        tx.get(db.collection('reservation/council/tickets').where('customerUid','==',uid))
      ]);
      if (!profile.exists) return {state:'already_deleted'};
      await requireSettledDeposits(tx, uid);
      const missed = await planMissedRefunds(tx, db, uid);
      const [waiting,lock,managed] = await Promise.all([
        tx.get(topupQueues.where('uid','==',uid).where('status','==','waiting')),
        tx.get(topupLocks.doc(uid)),
        tx.get(db.collection('info/booths/items').where('managerUids','array-contains',uid))
      ]);
      if (profile.get('withdrawalId') !== attempt.id || profile.get('status') !== 'active' ||
          reversals.docs.some(job=>!missed.jobs.has(job.id))) throw new HttpsError('failed-precondition','잔액과 처리 중인 거래·충전 요청을 확인해 주세요.',{withdrawalReason:'settlement_pending'});
      if (bookings.docs.some(d=>[...classStates,'held'].includes(d.get('status')))) throw new HttpsError('failed-precondition','부스 대기표를 먼저 완료하거나 취소해 주세요.',{withdrawalReason:'reservation_pending'});
      const studentId = String(profile.get('studentId') || '');
      const registry = /^\d{1,10}$/.test(studentId) ? await tx.get(db.doc('users/_directory/studentIds/'+studentId)) : null;
      if (!Number.isSafeInteger(profile.get('balance')) || profile.get('balance') < 0) throw new HttpsError('failed-precondition','잔액 확인이 필요합니다.',{withdrawalReason:'invalid_balance'});
      const balance = profile.get('balance') + missed.total;
      if (!Number.isSafeInteger(balance) || balance<0) throw new HttpsError('failed-precondition','잔액 확인이 필요합니다.',{withdrawalReason:'invalid_balance'});
      if (balance>0) {
        if (request.data?.forfeitBalance !== true || request.data?.confirmedBalance !== balance) {
          // Older clients delete their Auth user on ANY successful response.
          // Only clients that check the result state can receive a consent step.
          if (request.data?.confirmationFlow === true) {
            tx.update(userRef, {withdrawalId: FieldValue.delete()});
            return {state:'confirm_balance', balance};
          }
          throw new HttpsError('failed-precondition','예약 취소·환불 후 남은 포인트의 포기 여부를 확인하세요.',{balance});
        }
        tx.create(db.collection('bank/ledger/transactions').doc(),{type:'balance_forfeiture',uid,amount:-balance,
          participantUids:[uid],processedBy:uid,memo:'회원 탈퇴 시 잔액 포기 동의',createdAt:FieldValue.serverTimestamp()});
      }
      // Commit cleanup only after all withdrawal checks, including balance consent.
      for (const row of waiting.docs) {
        tx.update(row.ref,{status:'cancelled',cancelledAt:FieldValue.serverTimestamp(),reason:'withdrawal'});
      }
      if (lock.exists) tx.delete(lock.ref);
      for (const booth of managed.docs) {
        tx.update(booth.ref,{managerUids:FieldValue.arrayRemove(uid),updatedAt:FieldValue.serverTimestamp()});
      }
      if (normalizeRole(profile.get('role'))==='booth_rep') {
        tx.create(db.collection('reservation/_alerts/boothDepartures').doc(attempt.id),{
          booths:managed.docs.map(b=>({name:b.get('name') || b.id,remaining:b.get('managerUids').filter(id=>id!==uid).length})),
          createdAt:FieldValue.serverTimestamp()
        });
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
      tx.delete(inboxRef(db,uid));
      if (profile.get('passkeyId')) tx.delete(db.collection('passkeys').doc(profile.get('passkeyId')));
      for (const name of ['paymentSecrets','paymentEnrollments','operatorFactors']) tx.delete(db.collection(name).doc(uid));
      tx.delete(db.doc('reservation/_alerts/waitAlertSettings/'+uid));
      tx.delete(routeRef(db, uid));
      tx.delete(userRef);
      return {state:'deleted'};
    });
  } catch (error) {
    await db.runTransaction(async tx=>{
      const profile = await readProfile(db, uid, tx);
      if (profile.get('withdrawalId') === attempt.id) tx.update(profile.ref,{withdrawalId:FieldValue.delete()});
    });
    throw error;
  }
}

// 사용자는 요청만 만들 수 있고, 실제 이름·학번 변경은 관리자의 승인 트랜잭션에서만 수행한다.
export const requestProfileChange = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  if (await isRootUid(request.auth.uid)) throw new HttpsError("permission-denied","최상위 관리자 프로필은 변경할 수 없습니다.");
  const requestedName = profileName(request.data?.name);

  const requestRef = db.doc(`users/_directory/profileChangeRequests/${request.auth.uid}`);
  const result = await db.runTransaction(async (tx) => {
    const [userSnap, changeSnap] = await readProfiles(db, [request.auth.uid], tx, requestRef);
    if (!userSnap.exists || userSnap.data().status !== "active") throw new HttpsError("permission-denied", "사용할 수 없는 계정입니다.");
    checkSession(userSnap.data(),request.auth);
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

export const reviewProfileChangeRequest = operationalCall('reviewProfileChangeRequest',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1"]);
  const uid = String(request.data?.uid || "").trim();
  const approve = request.data?.approve === true;
  if (!uid || uid.length > 160) throw new HttpsError("invalid-argument", "정보 수정 요청을 찾을 수 없습니다.");
  if (await isRootUid(uid)) throw new HttpsError("permission-denied","최상위 관리자 프로필은 변경할 수 없습니다.");
  const requestRef = db.doc(`users/_directory/profileChangeRequests/${uid}`);

  const result = await db.runTransaction(async (tx) => {
    const [userSnap, changeSnap] = await readProfiles(db, [uid], tx, requestRef);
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
    const nameUpdate = { name: requestedName, nameParts: nameParts(requestedName), updatedAt: FieldValue.serverTimestamp() };
    if (userSnap.get("isTeacher")) {
      tx.update(userSnap.ref, nameUpdate);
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
    relocateProfile(tx, db, uid, userSnap, { ...nameUpdate, studentId: requestedStudentId });
    if (changingStudentId && oldStudentIdRef && oldIdSnap?.exists && oldIdSnap.data().uid === uid) tx.delete(oldStudentIdRef);
    if (!newIdSnap.exists) tx.create(newStudentIdRef, { uid, createdAt: FieldValue.serverTimestamp() });
    tx.update(requestRef, { status: "approved", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: request.auth.uid, resolutionReason: null });
    return { state: "approved" };
  });
  return result;
});

// 권한·정지 변경은 브라우저의 직접 Firestore 쓰기가 아니라 서버 트랜잭션과
// 감사 로그를 거치게 한다. 이력에는 민감한 계정 정보가 아닌 변경 전후 값만 남긴다.
// 다른 사람이 먼저 가입해 차지한 학번을 관리자가 풀어 준다.
// 차지한 계정은 학번을 비우고 정지하며, 잔액과 거래 기록은 그대로 둔다.
export const releaseStudentId = operationalCall('releaseStudentId',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1"]);
  const uid = String(request.data?.uid || "").trim();
  // An administrator may still need to release a legacy number already attached to a profile.
  const studentId = String(request.data?.studentId ?? '').trim();
  if (!/^\d{1,10}$/.test(studentId)) throw new HttpsError("invalid-argument", "기존 학번을 확인해 주세요.");
  if (!uid || uid.length > 160 || uid.includes("/") || uid === request.auth.uid) throw new HttpsError("invalid-argument", "다른 사용자 계정만 처리할 수 있습니다.");
  await db.runTransaction(async (tx) => {
    await requireActiveRole(request, ["admin1"], tx);
    const registry = db.doc(`users/_directory/studentIds/${studentId}`);
    const [target, registered] = await readProfiles(db, [uid], tx, registry);
    if (!target.exists || await isRootUid(uid) || isProtectedAccount(request.auth.uid, uid, target.data())) {
      throw new HttpsError("permission-denied", "이 계정의 학번은 해제할 수 없습니다.");
    }
    if (!["member", "booth_rep"].includes(normalizeRole(target.get("role"))) || target.get("studentId") !== studentId ||
        (registered.exists && registered.get("uid") !== uid)) {
      throw new HttpsError("failed-precondition", "이 계정에 등록된 학번이 아닙니다. 새로고침한 뒤 다시 확인하세요.");
    }
    if (target.get("withdrawalId")) throw new HttpsError("failed-precondition", "탈퇴 처리 중인 계정입니다.");
    relocateProfile(tx, db, uid, target, { studentId: "", status: "suspended", releasedStudentId: studentId,
      studentIdReleasedAt: FieldValue.serverTimestamp(), adminChangeAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid,
      workBooth: FieldValue.delete(), boothSession: FieldValue.delete(), boothChallenge: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
    if (registered.exists) tx.delete(registry);
  });
  await syncReservationAccess(uid);
  return { ok: true };
});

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

export const updateUserAccess = operationalCall('updateUserAccess',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ["admin1", "admin"]);
  const data = request.data || {};
  const role = normalizeRole(data.role);
  const bulk = data.targets !== undefined;
  const targets = bulk ? data.targets : [{uid:data.uid}];
  if (!Array.isArray(targets) || !targets.length || targets.length > 50 ||
      targets.some(t => typeof t?.uid !== "string" || !t.uid.trim() || t.uid !== t.uid.trim() ||
        t.uid.length > 160 || t.uid.includes("/") || t.uid === request.auth.uid) ||
      new Set(targets.map(t => t.uid)).size !== targets.length) {
    throw new HttpsError("invalid-argument", "다른 사용자 1~50명을 중복 없이 선택하세요.");
  }
  if (!["member", "teacher", "booth_rep", "support", "council", "admin1", "deposit_checker"].includes(role) ||
      (bulk ? data.status !== undefined : !["active", "suspended"].includes(data.status))) {
    throw new HttpsError("invalid-argument", "변경할 권한 또는 상태가 올바르지 않습니다.");
  }

  const changes = await db.runTransaction(async tx => {
    await requireActiveRole(request, ["admin1"], tx);
    // 프로필 이동과 부스 연결 해제 전에 모든 대상의 최신 상태를 검사한다.
    const profiles = await readProfiles(db, targets.map(({uid}) => uid), tx);
    const plans = await Promise.all(targets.map(async (item,i) => {
      const {uid} = item;
      const target = profiles[i];
      const account = target.data();
      if (!account || account.withdrawalId || await isRootUid(uid) || isProtectedAccount(request.auth.uid, uid, account)) {
        throw new HttpsError("permission-denied", "변경할 수 없는 계정이 포함되어 있습니다.");
      }
      const previous = normalizeRole(account.role || "member");
      const current = previous === "member" && account.isTeacher ? "teacher" : previous;
      const status = bulk ? account.status : data.status;
      const staleStatusAction = !bulk && data.expectedStatus !== undefined &&
        (role !== current || data.expectedStatus !== account.status);
      if (staleStatusAction || (bulk && (normalizeRole(item.role) !== current || item.status !== status || !["active","suspended"].includes(status)))) {
        throw new HttpsError("failed-precondition", "계정 정보가 바뀌었습니다. 목록을 새로 불러온 뒤 다시 선택하세요.");
      }
      if (current === "teacher" && !["teacher", "member"].includes(role)) {
        throw new HttpsError("failed-precondition", "교사 계정은 회원으로만 되돌릴 수 있습니다.");
      }
      if (["shop","settlement"].includes(previous)) {
        throw new HttpsError("invalid-argument", "상점·정산 계정의 등급은 변경할 수 없습니다.");
      }
      const detach = previous !== role && [previous, role].includes("booth_rep");
      return {uid,target,previous,current,status,detach};
    }));
    const updates = [];
    const booths = new Map();
    const departing = plans.filter(p => p.detach).map(p => p.uid);
    // array-contains-any accepts up to 30 values. Read each group before writing.
    for (let i=0; i<departing.length; i+=30) {
      const group = departing.slice(i,i+30);
      const assignments = await tx.get(db.collection("info/booths/items").where("managerUids","array-contains-any",group));
      for (const booth of assignments.docs) booths.set(booth.id, booth.ref);
    }
    for (const {uid,target,previous,current,status} of plans) {
      if (bulk && current === role) continue;
      if (status !== target.get("status")) tx.delete(windowRef(db,uid));
      const clearSession = previous !== role || status !== "active";
      relocateProfile(tx, db, uid, target, {
        role, status, ...(role === "member" || role === "teacher" ? {isTeacher:role === "teacher"} : {}),
        adminChangeAt:FieldValue.serverTimestamp(), updatedBy:request.auth.uid,
        ...(clearSession ? {workBooth:FieldValue.delete(),boothSession:FieldValue.delete(),boothChallenge:FieldValue.delete()} : {}),
        updatedAt:FieldValue.serverTimestamp()
      });
      tx.set(db.doc("reservation/council/bankAccess/" + uid), {unifiedAdmin:status === "active" && role === "admin1"}, {merge:true});
      updates.push({uid,role,status,clearSession});
    }
    for (const ref of booths.values()) {
      tx.update(ref, {managerUids:FieldValue.arrayRemove(...departing),updatedAt:FieldValue.serverTimestamp()});
    }
    return updates;
  });
  return bulk ? {ok:true,changes} : {ok:true,uid:data.uid,role,status:data.status,changes};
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
    ...(typeof source.reservationsEnabled === 'boolean' ? {reservationsEnabled:source.reservationsEnabled} : {}),
    ...(typeof source.onsitePaymentsEnabled === 'boolean' ? {onsitePaymentsEnabled:source.onsitePaymentsEnabled} : {}),
    systemOpen: source.systemOpen === true, paymentsEnabled: source.paymentsEnabled === true,
    topupEnabled: source.topupEnabled === true, autoTopupEnabled: source.autoTopupEnabled === true,
    ...(typeof source.newTopupsEnabled==='boolean' ? {newTopupsEnabled:source.newTopupsEnabled} : {}),
    refundEnabled: source.refundEnabled === true, forcePaymentPassword: source.forcePaymentPassword === true,
    topupTestEnabled: source.topupTestEnabled === true,
  };
}
export const saveOperationalConfig = operationalCall('saveOperationalConfig',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  if (typeof request.data?.bingoEnabled === 'boolean') {
    const bingoEnabled = request.data.bingoEnabled;
    await db.runTransaction(async tx => {
      await requireActiveRole(request, bingoOperatorRoles, tx);
      tx.set(db.doc('info/site'), {bingoEnabled, updatedBy:request.auth.uid, updatedAt:FieldValue.serverTimestamp()}, {merge:true});
    });
    return {ok:true, bingoEnabled};
  }
  await requireActiveRole(request, ["admin1", "admin"]);
  if(typeof request.data?.festivalEnded==='boolean'){
    const festivalEnded=request.data.festivalEnded;
    await db.runTransaction(async tx=>{
      await requireActiveRole(request,['admin1'],tx);
      tx.set(db.doc('info/site'),{festivalEnded,updatedBy:request.auth.uid,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    });
    return {ok:true,festivalEnded};
  }
  if(request.data?.resumeCollectors===true) return resumeCollectors(db,request,requireActiveRole);
  if(request.data?.boothPayments) {
    const {id,paused}=request.data.boothPayments;
    if(typeof id!=='string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id) || typeof paused!=='boolean')
      throw new HttpsError('invalid-argument','부스와 결제 상태를 확인하세요.');
    await db.runTransaction(async tx=>{
      await requireActiveRole(request,['admin1'],tx);
      if(id!=='council' && !(await tx.get(db.doc('info/booths/items/'+id))).exists)
        throw new HttpsError('not-found','부스를 찾을 수 없습니다.');
      tx.set(db.doc('info/site'),{paymentStops:{[id]:paused},updatedBy:request.auth.uid,
        updatedAt:FieldValue.serverTimestamp()},{merge:true});
    });
    return {ok:true,paused};
  }
  const next = normalizeOperationalConfig(request.data?.config);
  const configRef = db.doc("info/site");
  await db.runTransaction(async (tx) => {
    await requireActiveRole(request, ['admin1'], tx);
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

// Online council reservations use the event window, independently of onsite QR sales.
function councilBookingDeadline(settings, now = Date.now()) {
  const start = settings?.reservationStartAt?.toMillis?.();
  const end = settings?.reservationEndAt?.toMillis?.();
  if (settings?.acceptingReservations !== true || settings.breakActive || councilPauseActive(settings, "all") ||
      !(start <= now && now < end)) {
    throw new HttpsError("failed-precondition", "현재 학생회 먹거리 부스 예약 접수 시간이 아니거나 접수가 중지되었습니다.");
  }
  return end;
}

// Old checkouts used random document IDs and a separate R- serial.
// An old number is accepted only when it matches the stored ticket.
function councilNumberMatches(id, number) {
  if (/^council-(?:food-)?\d+$/.test(id)) return /^council-(?:food-)?\d{4,}$/.test(id) && number === id;
  return /^R-\d{4,}$/.test(number);
}

// This endpoint is server-to-server only. A reservation is never trusted merely because a browser supplied an amount.
export const createReservationCheckout = onRequest({ region: REGION, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret], cors: false }, async (req, res) => {
  try {
    const input = parseReservationRequest(req);
    const reservationId = String(input.reservationId || "").trim(), reservationNo = String(input.reservationNo || "").trim();
    const amount = positiveInteger(input.amount, "결제 금액"), menuName = String(input.menuName || "").trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{8,160}$/.test(reservationId) || !councilNumberMatches(reservationId,reservationNo) || !menuName) throw new HttpsError("invalid-argument", "예약 결제 정보가 올바르지 않습니다.");
    const checkoutRef = db.doc(`bank/checkout/reservationCheckouts/${reservationId}`), merchantRef = db.doc(`users/${RESERVATION_MERCHANT_UID}`);
    const checkout = await db.runTransaction(async (tx) => {
      const [existing, merchantSnap, ticketSnap, event, site] = await tx.getAll(checkoutRef, merchantRef,
        db.doc(`reservation/council/tickets/${reservationId}`), db.doc("reservation/council/settings/event"), db.doc("info/site"));
      if (site.get("festivalEnded") === true || site.get("systemOpen") === false || site.get("paymentStops.council") === true || site.get("paymentsEnabled") === false || site.get("reservationsEnabled") === false) throw new HttpsError("failed-precondition","운영이 중지되었습니다.");
      const deadline = councilBookingDeadline(event.data());
      const ticket = ticketSnap.data();
      if (!ticket?.customerUid || ticket.currentStatus !== "payment_pending" || ticket.menuPrice !== amount || ticket.reservationNo !== reservationNo || (ticket.reservationId && ticket.reservationId !== reservationId)) {
        throw new HttpsError("failed-precondition", "결제 가능한 예약을 확인해 주세요.");
      }
      if (existing.exists) {
        const data = existing.data();
        if (data.reservationId !== reservationId || data.amount !== amount || data.reservationNo !== reservationNo) throw new HttpsError("already-exists", "기존 예약 결제 요청과 일치하지 않습니다.");
        if (data.status !== "pending" || !(data.expiresAt?.toMillis?.() > Date.now())) {
          throw new HttpsError("failed-precondition", "예약 결제 시간이 만료되었거나 이미 결제되었습니다.");
        }
        if (!data.bookingUid) tx.update(checkoutRef, { bookingUid:ticket.customerUid });
        return { id: existing.id, ...data };
      }
      // 기존 예약 결제 상점의 누적 잔액은 절대 초기화하지 않는다.
      if (!merchantSnap.exists) {
        tx.create(merchantRef, { name: "복성고 학생회 먹거리 부스", studentId: "SYSTEM", role: "settlement", status: "active", balance: 0, systemMerchant: true, updatedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp() });
      }
      const expiresAt = Math.min(ticket.createdAt.toMillis() + RESERVATION_CHECKOUT_TTL_MS, deadline);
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

export const getReservationCheckout = operationalCall('getReservationCheckout',{ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "결제 요청을 찾을 수 없습니다.");
  const snapshot = await db.doc(`bank/checkout/reservationCheckouts/${checkoutId}`).get();
  if (!snapshot.exists) throw new HttpsError("not-found", "결제 요청을 찾을 수 없습니다.");
  const item = snapshot.data();
  const owner = item.bookingUid || item.payerUid ||
    (await db.doc(`reservation/council/tickets/${checkoutId}`).get()).get('customerUid');
  if (owner !== request.auth.uid) throw new HttpsError("permission-denied","본인 예약만 결제할 수 있습니다.");
  let refundStatus = null;
  if (item.status === "paid" && item.transactionId) {
    const job = await db.collection("bank/ledger/cancellationRequests").doc(item.transactionId).get();
    if (job.get("payerUid") === request.auth.uid && ["processing","approved","awaiting_consent","declined"].includes(job.get("status"))) {
      refundStatus = job.get("status");
    }
  }
  const expiresAt = item.status === "pending"
    ? Math.min(item.expiresAt?.toMillis?.() || 0, councilBookingDeadline((await db.doc("reservation/council/settings/event").get()).data()))
    : item.expiresAt?.toMillis?.();
  if (item.status === "pending" && expiresAt <= Date.now()) throw new HttpsError("failed-precondition", "결제 시간이 만료되었습니다. 예약 페이지에서 다시 시도해 주세요.", {reason:"expired"});
  return { checkout: { id: snapshot.id, refundStatus, reservationNo: item.reservationNo, menuName: item.menuName, amount: item.amount, status: item.status, expiresAt: expiresAt || null } };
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
    const site = await tx.get(db.doc("info/site"));
    if (site.get("festivalEnded") === true || site.get("systemOpen") === false || site.get("paymentStops.council") === true || site.get("paymentsEnabled") === false || site.get("reservationsEnabled") === false) throw new HttpsError("failed-precondition","예약 결제가 중지되었습니다.");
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
    const deadline = council ? councilBookingDeadline((await tx.get(db.doc("reservation/council/settings/event"))).data()) : Infinity;
    if (Math.min(currentExpiry, deadline) !== expectedExpiry) return {expiresAt:Math.min(currentExpiry, deadline)};
    const expiresAt = Math.min(currentExpiry + 60_000, deadline);
    if (expiresAt <= currentExpiry) throw new HttpsError("failed-precondition", "예약 마감 시각 이후로 연장할 수 없습니다.");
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

export const payReservationCheckout = operationalCall('payReservationCheckout',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret] }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const checkoutId = String(request.data?.checkoutId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(checkoutId)) throw new HttpsError("invalid-argument", "결제 요청을 찾을 수 없습니다.");
  const checkoutRef = db.doc(`bank/checkout/reservationCheckouts/${checkoutId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result=await inOrder(db,'payment:'+RESERVATION_MERCHANT_UID,payCouncilGroup,{
    uid:request.auth.uid,orderId:checkoutId,request,checkoutRef,transactionRef,
    ticketRef:db.doc('reservation/council/tickets/'+checkoutId),
    proofRef:grantRef(db,request.data?.approval),
  });
  return { ok: true, alreadyPaid: result.alreadyPaid, returnUrl: `https://bokseong.github.io/bank/reservation/?checkout=${encodeURIComponent(checkoutId)}` };
});

// One read of the active line and counters per group. inOrder separates repeated
// payers and order IDs, and retries a rejected group as smaller transactions.
async function payCouncilGroup(jobs) {
  return db.runTransaction(async tx=>{
    const merchantRef=db.doc('users/'+RESERVATION_MERCHANT_UID);
    const settingsRef=db.doc('reservation/council/settings/event');
    const queueRef=db.doc('reservation/council/counters/queue');
    const eventsRef=db.doc('reservation/council/counters/reservationEvent');
    const refs=jobs.flatMap(j=>[j.checkoutRef,j.ticketRef,j.proofRef].filter(Boolean));
    const [{user,site,lookup},active]=await Promise.all([
      readGroupProfiles(tx,jobs.map(j=>j.uid),[merchantRef,settingsRef,queueRef,eventsRef,...refs]),
      tx.get(jobs[0].ticketRef.parent.where('currentStatus','in',['waiting','called','preparing','ready']).orderBy('queueOrder').select('queueOrder'))
    ]);
    const merchantSnap=lookup(merchantRef),config=site.data()||{},settings=lookup(settingsRef).data();
    let queueOrder=Number(lookup(queueRef).get('value')||0),serial=Number(lookup(eventsRef).get('value')||0);
    let ahead=active.size,total=0,latest;
    const results=jobs.map(({uid,orderId:checkoutId,request,checkoutRef,ticketRef,transactionRef,proofRef})=>{
      const checkoutSnap=lookup(checkoutRef),payerSnap=user(uid);
      checkSession(payerSnap.data(),request.auth);
      if (payerSnap.get('withdrawalId') || !paymentRoles.includes(normalizeRole(payerSnap.data()?.role)) || hasBoothSession(payerSnap.data(), request.auth)) throw new HttpsError("permission-denied", "일반 모드에서 결제하세요.");
      if (!checkoutSnap.exists) throw new HttpsError("not-found", "결제 요청을 찾을 수 없습니다.");
      const checkout = checkoutSnap.data();
      if (checkout.status === "paid") {
        if (checkout.payerUid !== request.auth.uid) throw new HttpsError("already-exists", "이미 다른 사용자가 결제한 주문입니다.");
        return { alreadyPaid: true, transactionId: checkout.transactionId, checkout: { id: checkoutSnap.id, ...checkout } };
      }
      const ticket = lookup(ticketRef).data();
      const menuIds = (ticket?.items || [{menuId:ticket?.menuId}]).map(item => item.menuId);
      councilBookingDeadline(settings);
      if (menuIds.some(key => councilPauseActive(settings, key))) {
        throw new HttpsError('failed-precondition','판매가 중지된 메뉴는 결제할 수 없습니다.');
      }
      if (ticket?.customerUid !== request.auth.uid || (checkout.bookingUid && checkout.bookingUid !== request.auth.uid)) throw new HttpsError("permission-denied","본인 예약만 결제할 수 있습니다.");
      if (ticket?.currentStatus !== "payment_pending" || ticket.paymentCheckoutId !== checkoutId) throw new HttpsError("failed-precondition","결제 가능한 예약을 확인해 주세요.");
      if (checkout.status !== "pending" || !(checkout.expiresAt?.toMillis?.() > Date.now())) throw new HttpsError("failed-precondition", "결제 요청이 만료되었거나 사용할 수 없습니다.");
      if (!Number.isSafeInteger(checkout.amount) || checkout.amount !== ticket.menuPrice ||
          checkout.amount < Math.max(1, Number(config.minPayment || 1)) || checkout.amount > Number(config.maxPayment || 1000000)) {
        throw new HttpsError("failed-precondition", "예약 금액과 결제 한도를 확인해 주세요.");
      }
      if (config.festivalEnded === true || config.systemOpen === false || config.paymentStops?.council === true || config.paymentsEnabled === false || config.reservationsEnabled === false) throw new HttpsError("failed-precondition", "현재 결제가 중지되어 있습니다.");
      if (!payerSnap.exists || payerSnap.data().status !== "active" || Number(payerSnap.data().balance || 0) < checkout.amount) throw new HttpsError("failed-precondition", "포인트 잔액이 부족합니다.",{bsCode:"PAY-01"});
      if (!merchantSnap.exists || merchantSnap.data().status !== "active") throw new HttpsError("failed-precondition", "예약 결제 계정을 준비하지 못했습니다.");
      if (ticket.paymentTransactionId || checkout.reservationId !== checkoutId ||
          (ticket.reservationId && ticket.reservationId !== checkoutId) ||
          ticket.reservationNo !== checkout.reservationNo ||
          !councilNumberMatches(checkoutId,checkout.reservationNo))
        throw new HttpsError('failed-precondition','예약 결제 연결을 확인하세요.');
      requireApproval(tx,proofRef ? lookup(proofRef) : null,payerSnap.data(),uid,checkoutRef.path,checkout.amount);
      queueOrder++;
      serial++;
      tx.update(ticketRef,{
        currentStatus:'waiting',queueOrder,teamsAhead:ahead,queueIndexAtCreation:ahead,
        requiredCookUids:[],completedCookUids:[],cookingStartedAt:null,
        currentAction:'payment_confirmed',handledBy:null,actionVersion:FieldValue.increment(1),undoState:null,
        lastEventId:'H-'+String(serial).padStart(4,'0'),paymentStatus:'paid',paymentTransactionId:transactionRef.id,
        paidAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()
      });
      tx.update(payerSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(payerSnap.data().balance || 0) - checkout.amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
      ahead++;
      total += checkout.amount;
      latest = transactionRef.id;
      tx.update(checkoutRef, { status: "paid", payerUid: request.auth.uid, transactionId: transactionRef.id, paidAt: FieldValue.serverTimestamp(), callbackState: "delivered", callbackDeliveredAt: FieldValue.serverTimestamp() });
      tx.create(transactionRef, { type: "reservation_payment", festivalBoothId:'council-food', payerUid: request.auth.uid, boothUid: RESERVATION_MERCHANT_UID, boothName: "복성고 학생회 먹거리 부스", amount: checkout.amount, memo: `${checkout.menuName} 예약 결제`.slice(0, 120), reservationId: checkout.reservationId, reservationNo: checkout.reservationNo, checkoutId: checkoutRef.id, participantUids: [request.auth.uid, RESERVATION_MERCHANT_UID], createdAt: FieldValue.serverTimestamp() });
      return { alreadyPaid: false, transactionId: transactionRef.id, checkout: { id: checkoutSnap.id, ...checkout } };
    });
    if(latest){
      tx.set(queueRef,{value:queueOrder},{merge:true});
      tx.set(eventsRef,{value:serial},{merge:true});
      tx.update(merchantRef,{balanceVersion:FieldValue.increment(1), balance:FieldValue.increment(total),lastTransactionId:latest,updatedAt:FieldValue.serverTimestamp()});
    }
    return results;
  },{maxAttempts:9});
}

// Recover checkouts committed by earlier versions while delivery was interrupted.
export const retryReservationCallbacks = onSchedule({ region: REGION, schedule: "every 1 minutes", timeZone: "Asia/Seoul", serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret] }, async () => {
  const pending = await db.collection("bank/checkout/reservationCheckouts").where("status", "==", "paid").where("callbackState", "in", ["pending", "failed", "delivering"]).get();
  const due = pending.docs.filter((item) => {
    const data = item.data();
    return data.callbackState === "delivering" ? (data.callbackLeaseUntil?.toMillis?.() || 0) <= Date.now() : (data.callbackNextRetryAt?.toMillis?.() || 0) <= Date.now();
  }).sort((a, b) => (a.data().callbackNextRetryAt?.toMillis?.() || 0) - (b.data().callbackNextRetryAt?.toMillis?.() || 0)).slice(0, 100);
  const [recovery, callbacks] = await Promise.allSettled([
    retryRefunds(db),
    (async () => {
      for (const item of due) await deliverReservationCallback(item.ref);
    })()
  ]);
  if (callbacks.status === 'rejected') throw callbacks.reason;
  if (recovery.status === 'rejected') throw recovery.reason;
  const refunds = recovery.value;
  logger.info("reservation callback retry completed", { retried: due.length, refunds });
});

export const listPaymentAudit = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  const admin=await requireActiveRole(request, ["admin", "admin1"]);
  const before = request.data?.before;
  if (before != null && (typeof before !== "string" || !/^[\w-]{1,160}$/.test(before))) throw new HttpsError("invalid-argument","잘못된 조회 위치입니다.");
  const merged=await readAuditRows(rtdb,'payments',ref=>before?ref.orderByKey().endBefore(before):ref.orderByKey(),50);
  const rows=[...merged.keys()].sort().reverse().slice(0,50).map(key=>({...merged.get(key),transactionId:key}));
  await recordAuditRead(request.auth.uid,'payments',admin.name);
  return {rows,more:merged.size>50};
});

export const listPaymentRecovery = operationalCall('listPaymentRecovery',{ region: REGION, enforceAppCheck: true }, async request => {
  const admin=await requireActiveRole(request, ["admin1", "admin"]);
  if(request.data?.scanNow===true){
    await reserveScan(db);
    await recordAuditRead(request.auth.uid,'settlement_check',admin.name);
    return {scannedNow:true,health:await scanLedger(db)};
  }
  const report=(await rtdb.ref("internal/reconciliation/report").get()).val();
  const health=report ? {mode:report.mode,fullAt:report.fullAt,checkedAt:report.checkedAt,counts:report.counts || {},examples:report.examples || [],transactions:report.transactions ?? null,accounts:report.accounts ?? null} : null;
  await recordAuditRead(request.auth.uid,'payment_recovery',admin.name);
  if (request.data?.summaryOnly===true) return {health,serviceHealth:await serviceReport()};
  const [refunds, reservationCallbacks, recent] = await Promise.all([
    db.collection("bank/ledger/cancellationRequests").where("status", "==", "processing").limit(100).get(),
    db.collection("bank/checkout/reservationCheckouts").where("callbackState", "==", "failed").limit(100).get(),
    db.collection("bank/ledger/transactions").orderBy("createdAt", "desc").limit(100).get(),
  ]);
  const rows = (snap, kind) => snap.docs.map(doc => ({ id: doc.id, kind, at: doc.data().createdAt?.toMillis?.() || 0, error: String(doc.data().callbackError || "").slice(0, 300) }));
  const eligible = recent.docs.filter(doc => ["payment", "external_payment", "reservation_payment", "refund", "cancellation"].includes(doc.data().type));
  const checks = await Promise.all(eligible.map(async doc => {
    const snap=await rtdb.ref('audit/transactions/payments/'+doc.id).get();
    return snap.exists() ? snap : rtdb.ref('paymentLogs/'+doc.id).get();
  }));
  const missingLogs = eligible.filter((_, index) => !checks[index].exists()).map(doc => ({ id: doc.id, kind: "audit", at: doc.data().createdAt?.toMillis?.() || 0, error: "" }));
  return { health, rows: [...rows(refunds, "refund").filter(row => refunds.docs.find(doc => doc.id === row.id)?.data().channel === "reservation"), ...rows(reservationCallbacks, "reservation"), ...missingLogs] };
});

export const retryPaymentRecovery = operationalCall('retryPaymentRecovery',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret] }, async request => {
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
  if (kind === "reservation") {
    const ref = db.doc(`bank/checkout/reservationCheckouts/${id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().status !== "paid") throw new HttpsError("failed-precondition", "완료된 결제가 아닙니다.");
    await deliverReservationCallback(ref);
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

export const requestReservationRefund = operationalCall('requestReservationRefund',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret] }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  const id = request.data?.transactionId;
  const requestedAt=Date.now();
  if (typeof id !== "string" || !/^[\w-]{8,160}$/.test(id)) throw new HttpsError("invalid-argument", "결제 코드를 확인해 주세요.");
  const job = db.collection("bank/ledger/cancellationRequests").doc(id);
  const result = await db.runTransaction(async tx => {
    const merchant = db.collection("users").doc(RESERVATION_MERCHANT_UID);
    const [payer, sale, existing, shop, config] = await readProfiles(db, [request.auth.uid], tx,
      db.collection("bank/ledger/transactions").doc(id), job, merchant, db.doc("info/site"));
    const payment = sale.data();
    if (payment?.type !== "reservation_payment" || payment.boothUid !== merchant.id || payment.payerUid !== request.auth.uid) {
      throw new HttpsError("permission-denied", "본인이 결제한 예약만 환불할 수 있습니다.");
    }
    if (existing.exists) return { status: existing.data().status, retry: true };
    const pickedUp=payment.reservationStatus==='picked_up';
    if (pickedUp && requestedAt>=pickupRefundUntil(payment)) return {status:'declined'};
    if (!pickedUp) await rejectMissedRefund(tx,db,payment);
    const ticket = await tx.get(db.collection("reservation/council/tickets").doc(payment.reservationId));
    if ((!ticket.exists && !pickedUp) || (ticket.exists &&
        (["no_show","cancelled"].includes(ticket.get("currentStatus")) ||
         pickedUp!==(ticket.get("currentStatus")==='picked_up')))) return {status:"declined"};
    if (ticket.exists && (ticket.get("paymentStatus") !== "paid" || ticket.get("paymentTransactionId") !== id ||
        ticket.get("menuPrice") !== payment.amount || (ticket.get("customerUid") && ticket.get("customerUid") !== request.auth.uid))) {
      throw new HttpsError("failed-precondition", "원결제 확인 중입니다. 잠시 후 다시 시도해 주세요.");
    }
    if (payer.data()?.status !== "active") throw new HttpsError("failed-precondition", "계정 상태를 확인하세요.");
    if (config.data()?.refundEnabled === false) throw new HttpsError("failed-precondition", "환불이 중지되어 있습니다.");
    const amount = positiveInteger(payment.amount, "예약 결제 금액");
    if (!Number.isSafeInteger(shop.data()?.balance) || shop.data().balance < amount) throw new HttpsError("failed-precondition", "예약 부스의 환불 가능 잔액이 부족합니다.");
    tx.create(job,{transactionId:id,channel:'reservation',boothId:'council',kind:'refund',
      status:'awaiting_consent',requesterUid:payment.payerUid,payerUid:payment.payerUid,
      shopUid:merchant.id,shopName:payment.boothName || '학생회',amount,
      payerConsent:true,shopConsent:false,reservationId:payment.reservationId,
      participantUids:[payment.payerUid,merchant.id],createdAt:Timestamp.fromMillis(requestedAt)});
    tx.set(db.doc('info/booths/items/council/staff/refunds'),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
    return {status:'awaiting_consent'};
  });
  if (result.retry && result.status === "processing") {
    await finishReservationRefund(job);
    return { status: (await job.get()).get("status") };
  }
  return { status: result.status };
});

export const settleReservationRefund = onDocumentCreated({
  region: REGION, document: "bank/ledger/cancellationRequests/{id}", retry: true, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret],
}, event => finishReservationRefund(event.data.ref));

// Legacy jobs are created in processing. New jobs enter processing only on approval.
export const completeCouncilRefund = onDocumentUpdated({
  region: REGION, document: "bank/ledger/cancellationRequests/{id}", retry: true, serviceAccount: paymentRuntime, secrets: [reservationPaymentSecret],
}, event => {
  const {before,after}=event.data;
  if(before.get('status')==='awaiting_consent' && after.get('channel')==='reservation' &&
     after.get('status')==='processing' && after.get('shopConsent')===true)
    return finishReservationRefund(after.ref);
});

async function finishReservationRefund(job) {
  const item = (await job.get()).data();
  if (item?.channel !== "reservation" || item.status !== "processing" || item.shopConsent===false) return;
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
    const account = await readProfile(db, approved ? item.payerUid : item.shopUid, tx);
    tx.update(account.ref, { balanceVersion:FieldValue.increment(1), balance: FieldValue.increment(item.amount), updatedAt: FieldValue.serverTimestamp() });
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

// Combine only requests that arrived in one event-loop turn. Each retry
// revalidates each caller and purchase against the same transaction snapshot.
let pendingReversals = [];
async function planReversal(tx, {auth, transactionId, kind, requestedAt}) {
  const requestRef = db.collection('bank/ledger/cancellationRequests').doc(transactionId);
  const paymentRef = db.collection('bank/ledger/transactions').doc(transactionId);
  const actor = await requireActiveRole({auth}, paymentRoles, tx);
  const [existing, paymentSnap, configSnap] = await tx.getAll(requestRef, paymentRef, db.doc('info/site'));
  if (configSnap.exists && configSnap.data().refundEnabled === false) throw new HttpsError("failed-precondition", "환불·결제 취소 기능이 현재 중지되어 있습니다.");
  if (existing.exists) throw new HttpsError("already-exists", "이 결제 건에는 이미 환불 또는 결제 취소 요청이 있습니다.");
  if (!paymentSnap.exists || paymentSnap.data().type !== "payment") throw new HttpsError("not-found", "환불할 수 없는 결제 기록입니다.");
  const payment = paymentSnap.data(), isPayer = payment.payerUid === auth.uid, isShop = payment.boothUid === auth.uid;
  if (!isPayer && !isShop) throw new HttpsError("permission-denied", "결제 당사자만 요청할 수 있습니다.");
  if (payment.nonRefundable === true) throw new HttpsError('failed-precondition','기부 완료 후에는 환불하거나 취소할 수 없습니다.');
  if (payment.amount === 0) throw new HttpsError("failed-precondition", "0원 결제는 환불하거나 결제를 취소할 수 없습니다.");
  const order = payment.orderId ? await tx.get(db.collection('bank/checkout/orders').doc(payment.orderId)) : null;
  await rejectMissedRefund(tx, db, payment, order, undefined, requestedAt.toMillis());
  let boothId = order?.get('festivalBoothId') || (await readProfile(db, payment.boothUid, tx)).get('settlementBoothId');
  if (!boothId) {
    const match=await tx.get(db.collection('info/booths/items').where('merchantUid','==',payment.boothUid).limit(1));
    boothId=match.docs[0]?.id;
  }
  return {requestRef, boothId, actorName:actor.name || null, data:{
    ...(boothId ? {boothId} : {}), transactionId, kind, requesterUid:auth.uid,
    shopUid:payment.boothUid, shopName:String(payment.boothName || "상점"), payerUid:payment.payerUid,
    amount:Number(payment.amount), memo:String(payment.memo || "").slice(0,120),
    participantUids:[payment.payerUid,payment.boothUid], payerConsent:isPayer, shopConsent:isShop,
    status:"awaiting_consent", createdAt:requestedAt,
  }};
}

async function submitReversals(batch) {
  if (pendingReversals === batch) pendingReversals = [];
  try {
    const results = await db.runTransaction(async tx => {
      const reader = groupedReads(tx);
      const plans = await Promise.allSettled(batch.map(job=>planReversal(reader,job)));
      const created = new Set(), booths = new Set();
      const outcomes = plans.map(plan=>{
        if (plan.status === 'rejected') {
          if (!(plan.reason instanceof HttpsError)) throw plan.reason;
          return {error:plan.reason};
        }
        const {requestRef, boothId, actorName, data} = plan.value;
        if (created.has(requestRef.id)) return {error:new HttpsError("already-exists", "이 결제 건에는 이미 환불 또는 결제 취소 요청이 있습니다.")};
        created.add(requestRef.id);
        tx.create(requestRef, data);
        if (boothId) booths.add(boothId);
        return {actorName};
      });
      // One notification marker per booth per atomic commit. The individual
      // request documents still trigger their own notifications.
      for (const id of booths) {
        tx.set(db.doc('info/booths/items/'+id+'/staff/refunds'),{updatedAt:FieldValue.serverTimestamp()},{merge:true});
      }
      return outcomes;
    });
    results.forEach(({error,actorName},i)=>error ? batch[i].reject(error) : batch[i].resolve(actorName));
  } catch (error) {
    for (const job of batch) job.reject(error);
  }
}

export const createPaymentReversalRequest = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const transactionId = String(request.data?.transactionId || "").trim();
  const kind = request.data?.kind === "refund" ? "refund" : "cancellation";
  if (!transactionId || transactionId.length > 160 || transactionId.includes('/')) throw new HttpsError("invalid-argument", "결제 기록을 찾을 수 없습니다.");
  // Keep the server receipt time even when the batch retries.
  const requestedAt = Timestamp.now();
  const actorName = await new Promise((resolve,reject)=>{
    const batch = pendingReversals;
    batch.push({auth:request.auth, transactionId, kind, requestedAt, resolve, reject});
    if (batch.length === 1) setImmediate(()=>void submitReversals(batch));
    if (batch.length === 32) pendingReversals = [];
  });
  await safeRtdbLog(`audit/transactions/reversals/${transactionId}`, {event:"requested", uid:request.auth.uid, actorName, kind, at:Date.now()});
  return {status:"awaiting_consent", kind};
});

export const respondPaymentReversal = operationalCall('respondPaymentReversal',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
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
    if (reversal.channel==='reservation') throw new HttpsError('permission-denied','학생회 먹거리 부스에서 처리하세요.');
    if (reversal.requesterUid === request.auth.uid || ![reversal.payerUid, reversal.shopUid].includes(request.auth.uid)) throw new HttpsError("permission-denied", "결제 상대방만 동의 또는 거절할 수 있습니다.");
    if (!approve) {
      tx.update(requestRef, { status: "declined", declinedBy: request.auth.uid, declinedAt: FieldValue.serverTimestamp() });
      return { status: "declined" };
    }
    const originalRef = db.doc(`bank/ledger/transactions/${transactionId}`);
    const [payerSnap, shopSnap, originalSnap] = await readProfiles(db, [reversal.payerUid, reversal.shopUid], tx, originalRef);
    if (originalSnap.get('nonRefundable') === true) throw new HttpsError('failed-precondition','기부 완료 후에는 환불하거나 취소할 수 없습니다.');
    if (!payerSnap.exists || !shopSnap.exists || !originalSnap.exists || originalSnap.data().type !== "payment") throw new HttpsError("failed-precondition", "결제 당사자 정보를 확인할 수 없습니다.");
    const amount = Number(reversal.amount);
    if (originalSnap.get('amount') !== amount || amount === 0) throw new HttpsError("failed-precondition", "원결제 금액을 확인하세요.");
    if (!Number.isSafeInteger(amount) || amount <= 0 || Number(shopSnap.data().balance || 0) < amount) throw new HttpsError("failed-precondition", "상점 포인트 잔액이 부족하여 처리할 수 없습니다.");
    await reconcileBoothRefund(tx, db, transactionId, originalSnap.data(), reversal);
    tx.update(payerSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(payerSnap.data().balance || 0) + amount, lastTransactionId: reversalTxRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(shopSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(shopSnap.data().balance || 0) - amount, lastTransactionId: reversalTxRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(requestRef, { payerConsent: true, shopConsent: true, status: "approved", consentedBy: request.auth.uid, consentedAt: FieldValue.serverTimestamp(), reversalTransactionId: reversalTxRef.id });
    tx.create(reversalTxRef, { type: "cancellation", payerUid: reversal.payerUid, boothUid: reversal.shopUid, boothName: String(reversal.shopName || "상점"), amount, memo: `${reversal.kind === "refund" ? "환불" : "결제 취소"}: ${String(reversal.memo || "")}`.slice(0, 120), participantUids: [reversal.payerUid, reversal.shopUid], processedBy: "mutual_consent", confirmedBy: request.auth.uid, cancellationRequestId: transactionId, originalTransactionId: transactionId, createdAt: FieldValue.serverTimestamp() });
    return { status: "approved", transactionId: reversalTxRef.id };
  });
  await safeRtdbUpdate(`audit/transactions/reversals/${transactionId}`, { event: result.status, respondedBy: request.auth.uid, at: Date.now() });
  return result;
});

// 웹과 입금 수집기는 상품권 묶음과 관리자 설정형 기한을 적용하는 V2 경로를 사용한다.
const TOPUP_PACKAGES_V2 = [1000, 5000, 10000, 15000, 20000];
const MAX_TOPUP_CART_TOTAL = 20000;
// 일반 충전은 정액을 포함해 31개, 테스트 송금은 0원을 제외한 1~30원이다.
const MIN_TOPUP_DISCOUNT = 0;
const MIN_TEST_TRANSFER = 1;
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

function topUpResponse(orderId, order) {
  const {requestedPoints, packageQuantities, transferAmount, subsidyAmount, bankAccountLabel, bankAccountNumber, status} = order;
  return {queued:false, orderId, requestedPoints, extensionCount:order.extensionCount || 0, test:!!order.test, packageQuantities, transferAmount,
    subsidyAmount, bankAccountLabel, bankAccountNumber, status, expiresAt:order.expiresAt.toMillis()};
}

const topupOrders=db.collection('bank/topup/topUpOrders');
const topupQueues=db.collection('bank/topup/topUpOrderQueues');
const topupLocks=db.collection('bank/topup/topUpUserLocks');

function checkTopupApplicant(profile,auth) {
  if (profile?.status!=='active' || profile.withdrawalId || !autoTopupRoles.includes(normalizeRole(profile.role)) ||
      hasBoothSession(profile,auth)) throw new HttpsError('permission-denied','현재 계정 상태 또는 이용 모드에서는 자동 충전을 신청할 수 없습니다.');
}

// Check orders as well as the user lock, including requests predating the lock.
async function outstanding(tx,uids,now) {
  const open=new Map();
  for(const [collection,status] of [[topupOrders,'pending'],[topupQueues,'waiting']]) {
    const rows=await tx.get(collection.where('uid','in',uids).where('status','==',status));
    for(const doc of rows.docs) {
      if(doc.get('expiresAt')?.toMillis()>now) open.set(doc.get('uid'),doc);
    }
  }
  return open;
}

async function availableAmounts(tx,basket,now) {
  const first=basket.test ? MIN_TEST_TRANSFER : MIN_TOPUP_DISCOUNT;
  const refs=Array.from({length:MAX_TOPUP_DISCOUNT-first+1},(_,i)=>{
    const offset=first+i;
    return db.doc('bank/topup/topupAmountLocks/'+(basket.test?offset:basket.total-offset));
  });
  const slots=await tx.getAll(...refs);
  // Never release an unpaid slot on time alone, even before the expiry job runs.
  // Older cancelled/reviewed orders can still own a legacy reservation.
  const stale=slots.filter(d=>d.get('state')==='reserved' && d.get('orderId') &&
    (d.get('expiresAt')?.toMillis() || 0)<=now);
  const prior=await snapshots(tx,stale.map(d=>topupOrders.doc(d.get('orderId'))));
  return slots.filter(slot=>{
    if(slot.get('extraReviews')?.length) return false;
    if(!slot.exists || ['paid','released'].includes(slot.get('state'))) return true;
    if(!stale.includes(slot)) return false;
    const order=prior(topupOrders.doc(slot.get('orderId')));
    return ['cancelled','expired'].includes(order.get('status')) && !order.get('collectorReviewId') &&
      order.get('expiresAt')?.toMillis()<=now;
  });
}

function issueTopup(tx,uid,cart,slot,config,queueRef) {
  const transferAmount=Number(slot.id), orderRef=topupOrders.doc();
  const requestedPoints=cart.test?transferAmount:cart.total;
  const subsidyAmount=requestedPoints-transferAmount;
  const expiresAt=Timestamp.fromMillis(Date.now()+ORDER_TTL_MS);
  const order={
    version:2,uid,packageQuantities:cart.quantities,requestedPoints,transferAmount,subsidyAmount,
    ...(cart.test?{test:true}:{}),
    status:'pending',createdAt:FieldValue.serverTimestamp(),expiresAt,
    bankAccountLabel:String(config.bankAccountLabel || '학생회 운영 계좌').slice(0,60),
    bankAccountNumber:String(config.bankAccountNumber || '').replace(/\s/g,'').slice(0,32)
  };
  tx.set(slot.ref,{orderId:orderRef.id,transferAmount,requestedPoints,subsidyAmount,expiresAt,reuseAfter:expiresAt,
    state:'reserved',version:2,updatedAt:FieldValue.serverTimestamp()});
  tx.create(orderRef,order);
  tx.set(topupLocks.doc(uid),{state:'pending',itemId:orderRef.id,reuseAfter:expiresAt,updatedAt:FieldValue.serverTimestamp()});
  if(queueRef) tx.update(queueRef,{status:'assigned',orderId:orderRef.id,assignedAt:FieldValue.serverTimestamp()});
  return topUpResponse(orderRef.id,order);
}

// Offers reserve queue positions, never amounts. A tab must be visible to
// claim an amount. The shortened expiry is also enforced by outstanding().
async function queueFor(tx,total,now) {
  const rows=await tx.get(topupQueues.where('requestedPoints','==',total)
    .where('status','==','waiting').orderBy('sequence'));
  return rows.docs.filter(d=>d.get('expiresAt').toMillis()>now);
}
// Check only the head that can receive an offer. A departed user's cancellation
// triggers the same handoff as an ordinary cancellation.
async function eligibleQueue(tx,waiting,count) {
  if (!count || !waiting.length) return waiting;
  const valid=[], invalid=[];
  let offset=0;
  while (valid.length<count && offset<waiting.length) {
    const candidates=waiting.slice(offset,offset+count-valid.length);
    offset+=candidates.length;
    const {user}=await readGroupProfiles(tx,candidates.map(row=>row.get('uid')),[]);
    for (const row of candidates) {
      const account=user(row.get('uid'));
      if (account.get('status')!=='active' || !autoTopupRoles.includes(normalizeRole(account.get('role')))) invalid.push(row);
      else if (!account.get('withdrawalId')) valid.push(row);
    }
  }
  for (const row of invalid) tx.update(row.ref,{status:'cancelled',cancelledAt:FieldValue.serverTimestamp(),reason:'account_ineligible'});
  return valid.concat(waiting.slice(offset));
}
function offerPlaces(tx,waiting,count,now) {
  for(const row of waiting.slice(0,count)) {
    if(row.get('offeredAt')) continue;
    tx.update(row.ref,{offeredAt:FieldValue.serverTimestamp(),
      expiresAt:Timestamp.fromMillis(Math.min(row.get('expiresAt').toMillis(),now+30000))});
  }
}
async function offerAvailable(total) {
  if(!total) return;
  await db.runTransaction(async tx=>{
    const now=Date.now(), waiting=await queueFor(tx,total,now);
    if(!waiting.length) return;
    const config=(await tx.get(db.doc('info/site'))).data();
    if(!config?.autoTopupEnabled || config.festivalEnded===true || config.systemOpen===false || config.topupEnabled===false ||
        total>Number(config.maxTopupAmount || MAX_TOPUP_CART_TOTAL)) return;
    const slots=await availableAmounts(tx,{total},now);
    offerPlaces(tx,await eligibleQueue(tx,waiting,slots.length),slots.length,now);
  });
}

export const topupQueueChanged=onDocumentWritten({
  region:REGION,retry:true,timeoutSeconds:90,document:'bank/topup/{kind}/{id}'
},async e=>{
  const {before,after}=e.data, row=after.data();
  if(!row) return;
  if(e.params.kind==='collectorWarnings' && !before.exists) {
    // Per-device transitions remain visible in the dashboard. Only an
    // actionable outage of the whole service warrants a push and inbox item.
    if(!row.pool) return;
    const stopped=row.state==='stopped';
    const config=await db.doc('info/site').get();
    if(config.get('festivalEnded')===true || config.get('systemOpen')===false || config.get('topupEnabled')===false ||
      config.get('autoTopupEnabled')!==true || config.get('newTopupsEnabled')===false ||
      !config.get('collectorPaused') || !!config.get('collectorRecovered')===stopped ||
      (row.incident && config.get('collectorIncident')!==row.incident)) return;
    const ticket=stopped && await tryIncident('PAY-51','checkCollectorHealth',{external:true});
    return notifyOperations(db,after,stopped?'offline':'online','입금 수집기',
      stopped?'수집기가 모두 끊겨 신규 자동 충전 접수를 중지했습니다.'+(ticket?' BS-PAY-51 (L3) · '+ticket:''):'수집기가 복구되었습니다. 확인 후 신규 자동 충전 접수를 재개하세요.',
      'admin.html#collector');
  }
  if(e.params.kind==='depositEvents' && row.deviceId && Number.isSafeInteger(row.receivedAt) &&
      row.receivedAt>0 && row.reason!=='unregistered_source' && (!before.exists || row.receiptId!==before.get('receiptId'))) {
    await legacyNotification(db,row.deviceId,Math.min(row.receivedAt,after.updateTime.toMillis()))
      .catch(()=>logger.warn('Collector notification timestamp could not be refreshed'));
  }
  if(e.params.kind==='depositEvents' && row.state==='review_required' &&
      (before.get('state')!=='review_required' || row.receiptId!==before.get('receiptId'))) {
    const current=await after.ref.get();
    if(current.get('state')!=='review_required' || current.get('reason')!==row.reason || current.get('held')) return;
    return notifyOperations(db,after,row.reason==='late_receipt'?'late':'review','입금 확인 필요',
      row.reason==='deadline_elapsed'?'입금 기한이 지났습니다. 금액이 잠겼습니다.':
      row.reason==='late_receipt'?'만료된 신청에 입금 알림이 도착했습니다.':'확인이 필요한 입금이 있습니다.','deposit.html?review=new');
  }
  if(row.test || !row.requestedPoints) return;
  if(e.params.kind==='topupAmountLocks' && !row.extraReviews?.length &&
     ((row.state==='released' && before.get('state')!=='released') || before.get('extraReviews')?.length))
    return offerAvailable(row.requestedPoints);
  if(e.params.kind==='topUpOrders') {
    if(row.status!==before.get('status') && ['paid','expired'].includes(row.status))
      await offerAvailable(row.requestedPoints);
    if(!before.exists && row.status==='pending')
      await topupNotice(db,after.ref,'assigned',row.expiresAt.toMillis());
    if(row.status==='pending' && row.collectorReviewId && !before.get('collectorReviewId'))
      await topupNotice(db,after.ref,'review');
  }
  if(e.params.kind!=='topUpOrderQueues') return;
  if(before.get('status')==='waiting' && ['cancelled','expired'].includes(row.status))
    return offerAvailable(row.requestedPoints);
  if(row.status!=='waiting' || !row.offeredAt || before.get('offeredAt')) return;
  const until=row.expiresAt.toMillis();
  if(until<=Date.now()) return expireDue(after.ref,'waiting',until);
  // Cloud Tasks can deliver twice and is not FIFO. Firestore owns the queue order.
  await Promise.all([
    topupNotice(db,after.ref,'offer',until),
    scheduleTopupOffer(after.id,until)
  ]);
});

async function scheduleTopupOffer(queueId,until) {
  const queue=getFunctions().taskQueue('locations/'+REGION+'/functions/expireTopupOffer');
  try {
    await queue.enqueue({queueId,until},{
      id:sha256('topup-offer|'+queueId+'|'+until),
      scheduleTime:new Date(until+1000)
    });
  } catch(error) {
    if(error.code==='functions/task-already-exists') return;
    // A missing queue or IAM binding cannot be fixed by replaying the event.
    // The scheduled sweep also expires waiting offers from Firestore.
    const status=error.httpResponse?.status ?? error.cause?.response?.status;
    if(status!==403 && status!==404) throw error;
    logger.error('topup_offer_timer_unavailable',{status,fallback:'deadline_sweep'});
  }
}

// Only the backend can dispatch this timer. The existing minute sweep is a fallback.
export const expireTopupOffer=onTaskDispatched({
  region:REGION,invoker:['festival-runtime@hs-bokseong.iam.gserviceaccount.com'],
  rateLimits:{maxConcurrentDispatches:10,maxDispatchesPerSecond:20},
  retryConfig:{maxAttempts:8,minBackoffSeconds:2,maxBackoffSeconds:30}
},async ({data})=>{
  const {queueId,until}=data||{};
  if(typeof queueId!=='string' || !/^[A-Za-z0-9_-]{1,160}$/.test(queueId) || !Number.isSafeInteger(until))
    throw new HttpsError('invalid-argument','대기 번호와 확인 기한을 확인하세요.');
  if(Date.now()<until) throw new HttpsError('unavailable','확인 기한이 아직 지나지 않았습니다.');
  await expireDue(topupQueues.doc(queueId),'waiting',until);
});

// Different amounts still query the same pending orders and queues. Give each
// batch a turn per instance, releasing it before RTDB logging. Firestore remains
// authoritative across instances, and a failed batch cannot block later ones.
let allocationTail=Promise.resolve();
function commitAllocation(work) {
  const pending=allocationTail.then(()=>db.runTransaction(work,{maxAttempts:9}));
  allocationTail=pending.then(()=>{},()=>{});
  return pending;
}

async function allocateGroup(jobs) {
  const results=await commitAllocation(async tx=>{
    const {cart:basket}=jobs[0];
    const ids=jobs.map(job=>job.uid);
    const counter=db.doc('bank/topup/topUpQueueCounters/'+(basket.test?'test':basket.total));
    const extra=[counter,...ids.map(uid=>topupLocks.doc(uid)),...jobs.filter(x=>x.queueId).map(x=>topupQueues.doc(x.queueId))];
    const {user,site,lookup}=await readGroupProfiles(tx,ids,extra);
    for(const job of jobs) checkTopupApplicant(user(job.uid).data(),job.auth);
    const config=site.data()||{};
    if(config.festivalEnded===true || config.systemOpen===false || config.topupEnabled===false || config.autoTopupEnabled!==true)
      throw new HttpsError('failed-precondition','자동 계좌 충전이 현재 중지되어 있습니다.');
    if((config.newTopupsEnabled===false || config.collectorPaused===true) && jobs.some(job=>!job.queueId))
      throw new HttpsError('failed-precondition','신규 자동 충전 신청이 일시 중지되었습니다.');
    if(!basket.test && basket.total>Number(config.maxTopupAmount || MAX_TOPUP_CART_TOTAL))
      throw new HttpsError('failed-precondition','설정된 최대 충전 금액을 초과했습니다.');
    if(basket.test && config.topupTestEnabled!==true) throw new HttpsError('failed-precondition','테스트 충전이 꺼져 있습니다.');
    const now=Date.now();
    const prior=await outstanding(tx,ids,now);
    const queued=basket.test?[]:await queueFor(tx,basket.total,now);
    const assigned=jobs.map(job=>job.queueId && lookup(topupQueues.doc(job.queueId)).get('orderId')).filter(Boolean);
    const replay=await snapshots(tx,assigned.map(id=>topupOrders.doc(id)));
    const slots=await availableAmounts(tx,basket,now);
    // 충전 총액별로 직전 발급액 바로 아래부터 순환한다. 대기·재조회는 순서를 소모하지 않는다.
    slots.sort((a,b)=>Number(b.id)-Number(a.id));
    let lastAmount=lookup(counter).get('lastTransferAmount') ?? Infinity;
    let issued=false;
    const waiting=await eligibleQueue(tx,queued,slots.length);
    let sequence=Number(lookup(counter).get('nextSequence')||0),added=0;
    const responses=jobs.map(({uid,cart,queueId,accept})=>{
      const q=queueId && lookup(topupQueues.doc(queueId));
      if(q) {
        if(q.get('uid')!==uid) throw new HttpsError('permission-denied','대기 요청을 확인하세요.');
        if(q.get('status')==='assigned') {
          const order=replay(topupOrders.doc(q.get('orderId')));
          if(order.get('uid')!==uid) throw new HttpsError('failed-precondition','배정된 충전 요청을 확인하세요.');
          return {...topUpResponse(order.id,order.data()),assigned:true};
        }
        if(q.get('status')!=='waiting' || q.get('expiresAt').toMillis()<=Date.now()) {
          if(q.get('status')==='waiting') tx.update(q.ref,{status:'expired',expiredAt:FieldValue.serverTimestamp()});
          return {queued:false,closed:true};
        }
        if(q.get('requestedPoints')!==cart.total) throw new HttpsError('failed-precondition','충전 금액이 변경되었습니다.');
      }
      const active=prior.get(uid);
      if(active && active.ref.path!==q?.ref.path)
        throw new HttpsError('failed-precondition','이미 처리 대기 중인 자동 충전 요청이 있습니다.');
      const position=q?waiting.findIndex(d=>d.id===q.id)+1:waiting.length+added+1;
      if(!position) throw new HttpsError('failed-precondition','대기 요청을 확인하세요.');
      if(position<=slots.length && (!q || accept)) {
        if(q) waiting.splice(position-1,1);
        const next=slots.findIndex(slot=>Number(slot.id)<lastAmount);
        const [slot]=slots.splice(next<0?0:next,1);
        lastAmount=Number(slot.id);
        issued=true;
        return issueTopup(tx,uid,cart,slot,config,q?.ref);
      }
      if(q) return {queued:true,queueId,position,ahead:position-1,requestedPoints:cart.total,offerUntil:q.get('offeredAt')?q.get('expiresAt').toMillis():
        position<=slots.length?Math.min(q.get('expiresAt').toMillis(),now+30000):null};
      if(cart.test) throw new HttpsError('resource-exhausted','테스트 금액이 모두 사용 중입니다. 잠시 뒤 다시 시도해 주세요.');
      const entry=topupQueues.doc(),expiresAt=Timestamp.fromMillis(Date.now()+TOPUP_QUEUE_TTL_MS);
      sequence++;added++;
      tx.create(entry,{uid,requestedPoints:cart.total,packageQuantities:cart.quantities,sequence,status:'waiting',createdAt:FieldValue.serverTimestamp(),expiresAt});
      tx.set(topupLocks.doc(uid),{state:'queued',itemId:entry.id,reuseAfter:expiresAt,updatedAt:FieldValue.serverTimestamp()});
      return {queued:true,queueId:entry.id,requestedPoints:cart.total,position,ahead:position-1,sequence};
    });
    offerPlaces(tx,waiting,slots.length,now);
    if(added || issued) tx.set(counter,{
      ...(added && {nextSequence:sequence}),
      ...(issued && {lastTransferAmount:lastAmount}),
      updatedAt:FieldValue.serverTimestamp()
    },{merge:true});
    return responses;
  });
  await Promise.all(results.map(async (result,i)=>{
    const {uid,queueId,cart}=jobs[i];
    if(result.orderId && !result.assigned) {
      const {requestedPoints,transferAmount,subsidyAmount,test,expiresAt}=result;
      await safeRtdbLog('audit/transactions/collector/orders/'+result.orderId,{event:queueId?'order_assigned_from_queue_v2':'order_created_v2',uid,requestedPoints,transferAmount,subsidyAmount,test,expiresAt,at:Date.now()});
    } else if(result.queued && !queueId) {
      await safeRtdbLog('audit/transactions/collector/queues/'+result.queueId,{event:'queued',uid,requestedPoints:cart.total,sequence:result.sequence,at:Date.now()});
    }
  }));
  return results;
}

async function allocateTopUpOrderV2(request,cart,queueId) {
  const auth=request.auth,uid=auth.uid;
  if(!cart) {
    const result=await db.runTransaction(async tx=>{
      checkTopupApplicant((await readProfile(db,uid,tx)).data(),auth);
      const active=queueId ? await tx.get(topupQueues.doc(queueId)) : (await outstanding(tx,[uid],Date.now())).get(uid);
      if(!active) return {queued:false};
      if(active.get('uid')!==uid) throw new HttpsError('permission-denied','대기 요청을 확인하세요.');
      if(active.get('status')==='pending') return {...topUpResponse(active.id,active.data()),assigned:true};
      if(active.get('status')==='assigned') {
        const order=await tx.get(topupOrders.doc(active.get('orderId')));
        if(order.get('uid')!==uid) throw new HttpsError('failed-precondition','배정된 충전 요청을 확인하세요.');
        return {...topUpResponse(order.id,order.data()),assigned:true};
      }
      if(active.get('status')!=='waiting' || active.get('expiresAt').toMillis()<=Date.now()) return {queued:false,closed:true};
      return {cart:normalizeTopUpCart(active.get('packageQuantities')),id:active.id};
    });
    if(!result.cart) return result;
    cart=result.cart;
    queueId=result.id;
  }
  return inOrder(db,'topup:'+(cart.test?'test':cart.total),allocateGroup,{uid,auth,cart,queueId,accept:request.data?.accept!==false,groupKey:queueId?'claim':'new'});
}

export const createTopUpOrderV2 = operationalCall('createTopUpOrderV2',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  if (Object.prototype.hasOwnProperty.call(request.data || {}, 'uid')) throw new HttpsError('invalid-argument','자동 충전은 본인 계정에만 신청할 수 있습니다.');
  const cart = request.data?.test === true ? {quantities:{},total:0,test:true} : normalizeTopUpCart(request.data?.packageQuantities);
  return allocateTopUpOrderV2(request,cart);
});

export const claimQueuedTopUpOrderV2 = operationalCall('claimQueuedTopUpOrderV2',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const id = String(request.data?.queueId || '').trim();
  if (!id && request.data?.resume === true) return allocateTopUpOrderV2(request,null);
  if (!id || id.includes('/') || id.length>160) throw new HttpsError('invalid-argument','대기 요청을 찾을 수 없습니다.');
  return allocateTopUpOrderV2(request,null,id);
});

// 금액 잠금은 즉시 재발급되므로 최근 지급의 식별 정보는 별도로 유지한다.
// 은행의 공통 거래번호가 없는 알림은 추정만으로 다음 주문에 지급하지 않는다.
const depositGuard = amount => db.doc(`bank/topup/depositGuards/${amount}`);
const depositDigest = value => crypto.createHash("sha256").update(value).digest("hex");
function recordDepositPayment(tx, amount, orderId, eventId, event = {}, {newReceipt=false} = {}) {
  tx.set(depositGuard(amount), {
    orderId, eventId, paidAt: FieldValue.serverTimestamp(),
    // Manually confirmed receipts may already have copies from their review.
    ...(newReceipt ? {copyDeviceHashes: []} : {}),
    deviceId: event.deviceId || null,
    keyHash: event.notificationKey ? depositDigest(event.notificationKey) : null,
  });
}
// Never use the bank label as a transfer ID. Only correlate simultaneous
// notifications from different phones for the same amount and bank app.
function sameBankCopy(original,event) {
  return !!original?.deviceId && original.deviceId !== event.deviceId &&
    original.sourcePackage === event.sourcePackage && original.amount === event.amount &&
    Number.isFinite(original.receivedAt) && Math.abs(original.receivedAt-event.receivedAt) <= 15000;
}
function ambiguousDeposit(previous, event) {
  if (!previous || Date.now() - previous.paidAt.toMillis() > MAX_NOTIFICATION_AGE_MS) return false;
  return previous.deviceId !== event.deviceId || previous.multipleDevices === true ||
    previous.keyHash === depositDigest(event.notificationKey);
}

export const listCollectorAccounts = onCall({ region: REGION, serviceAccount: collectorRuntime, enforceAppCheck: true }, async request => {
  await requireActiveRole(request, ["admin1"]);
  if(request.data?.devicesOnly) return {devices:await deviceStatus(db)};
  return collectorAccounts(db);
});

export const registerCollectorDevice = onCall({ region: REGION, serviceAccount: collectorRuntime, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  return registerDevice(db, request, requireActiveRole);
});

// Log only the rejection category. Never log the notification, signature or device identity.
function rejectCollector(reason, message, details) {
  logger.warn("collector authorization rejected", {reason});
  throw new HttpsError("permission-denied", message, details);
}

// Flutter cloud_functions는 1회용 App Check 토큰 옵션을 제공하지 않는다.
// 이 경로는 활성 App Check와 Android Keystore 서명·등록 기기·이벤트 중복 방지로 검증한다.
export const ingestDepositNotificationV2 = operationalCall('ingestDepositNotificationV2',{ region: REGION, enforceAppCheck: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  if (request.auth.token?.collector !== true) rejectCollector("claim_missing", "등록된 입금 수집기만 사용할 수 있습니다.");
  if (request.data?.collectorUid != null && request.data.collectorUid !== request.auth.uid) rejectCollector("session_changed", "등록된 입금 수집기만 사용할 수 있습니다.");
  if(request.data?.heartbeat) {
    try { return await heartbeat(db,request,requireActiveRole,verifySignature); }
    catch (error) {
      if(error.code !== 'permission-denied') throw error;
      const reason=error.details?.reason || 'account_ineligible';
      rejectCollector(reason,error.message,{reason});
    }
  }
  const raw = request.data?.event || {};
  const amount = positiveInteger(raw.amount, "입금 금액");
  const receivedAt = positiveInteger(raw.receivedAt, "수신 시각");
  const deviceId = String(raw.deviceId || "").trim(), notificationKey = String(raw.notificationKey || "").trim().slice(0, 200), sourcePackage = String(raw.sourcePackage || "").trim().slice(0, 160), nonce = String(raw.nonce || "").trim().slice(0, 120), signature = String(raw.signature || "");
  if (!deviceId || !notificationKey || !sourcePackage || !nonce || !signature) throw new HttpsError("invalid-argument", "입금 알림 정보가 완전하지 않습니다.");
  const age = Date.now() - receivedAt;
  if (age > MAX_NOTIFICATION_AGE_MS) throw new HttpsError("failed-precondition", "너무 오래된 알림입니다.", {reason:"notification_expired"});
  if (age < -MAX_NOTIFICATION_AGE_MS) throw new HttpsError("failed-precondition", "기기의 날짜와 시간을 확인하세요.", {reason:"notification_clock_skew"});
  if (deviceId.includes("/") || deviceId.length > 160) throw new HttpsError("invalid-argument", "기기 ID가 올바르지 않습니다.");
  const deviceRef = db.doc(`bank/topup/collectorDevices/${deviceId}`);
  const event = { deviceId, notificationKey, sourcePackage, receivedAt, amount, nonce };
  const eventId = eventHash(event), eventRef = db.doc(`bank/topup/depositEvents/${eventId}`), lockRef = db.doc(`bank/topup/topupAmountLocks/${amount}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const commit = () => db.runTransaction(async (tx) => {
    // Re-check both assignment and device in the transaction that credits points.
    try {
      await requireActiveRole(request, collectorRoles, tx);
    } catch (error) {
      if (error.code === "permission-denied") rejectCollector("account_ineligible", error.message);
      throw error;
    }
    const deviceSnap = await tx.get(deviceRef);
    const device = deviceSnap.data();
    const packageAllowed = Array.isArray(device?.allowedPackages) && device.allowedPackages.includes(sourcePackage);
    if (!deviceSnap.exists || device.uid !== request.auth.uid || device.status !== "active") rejectCollector("device_ineligible", "등록되지 않은 수집기입니다.");
    // Legacy APKs signed the label. Only reconstruct it here, never store or match it.
    if (!verifySignature(device.publicKeySpki, canonicalEvent({ ...event, senderName: safeSenderName(raw.senderName) }), signature)) rejectCollector("signature_invalid", "수집기 서명을 검증하지 못했습니다.");
    // 동일 기기의 재시도와 다른 기기가 전송한 사본 모두 원래 처리 결과에 묶는다.
    const guardRef = depositGuard(amount), copyRef = guardRef.collection("copies").doc(eventId);
    const [seen, copy, lock, guard] = await tx.getAll(eventRef, copyRef, lockRef, guardRef);
    if (seen.exists || copy.exists) return { state: "duplicate", eventId: copy.get("eventId") || eventId };
    async function processEvent() {
      const previous = guard.data();
      const duplicate = async original => {
        // One copy per phone. A second notification from that phone can be
        // a separate transfer even when the amounts and timestamps coincide.
        // The amount guard already participates in every credit transaction.
        // Avoid a range read followed by an insert into the same collection.
        const indexed = previous?.eventId === original && Array.isArray(previous.copyDeviceHashes)
          && (!previous.multipleDevices || previous.copyDeviceHashes.length > 0);
        const deviceHash = depositDigest(deviceId);
        const alreadyCopied = indexed
          ? previous.copyDeviceHashes.includes(deviceHash)
          : !(await tx.get(guardRef.collection('copies').where('eventId','==',original)
              .where('deviceId','==',deviceId).limit(1))).empty;
        if (alreadyCopied) return extraReview('additional_deposit',lock.get('orderId') || null);
        tx.create(copyRef, { eventId: original, deviceId, receivedAt, sourcePackage,
          createdAt: FieldValue.serverTimestamp() });
        if (indexed)
          tx.update(guardRef,{multipleDevices:true,copyDeviceHashes:FieldValue.arrayUnion(deviceHash)});
        else if (previous?.eventId === original && !previous.multipleDevices)
          tx.update(guardRef,{multipleDevices:true});
        return { state: "duplicate", eventId: original };
      };
      if (!packageAllowed) {
        const orderId = lock.exists && lock.data().state === "reserved" && lock.data().version === 2 ? String(lock.data().orderId || "") : "";
        tx.create(eventRef, { ...event, orderId, state: "review_required", reason: "unregistered_source", createdAt: FieldValue.serverTimestamp() });
        return { state: "review_required", reason: "unregistered_source" };
      }
      const extraIds=lock.get('extraReviews')||[];
      const extraReview=(reason,relatedOrderId=null)=>{
        tx.create(eventRef,{...event,state:'review_required',reason,verifiedCollector:true,
          relatedOrderId,extraReview:true,createdAt:FieldValue.serverTimestamp()});
        tx.set(lockRef,{extraReviews:FieldValue.arrayUnion(eventId),
          ...(!lock.exists?{state:'released',transferAmount:amount,requestedPoints:Math.ceil(amount/1000)*1000}:{})},{merge:true});
        return {state:'review_required',reason};
      };
      if(extraIds.length) {
        const last=await tx.get(db.collection('bank/topup/depositEvents').doc(extraIds.at(-1)));
        if(sameBankCopy(last.data(),event)) return duplicate(last.id);
      }
      if (lock.get('state')==='paid' && lock.get('depositEventId')) {
        const paid=await tx.get(db.collection('bank/topup/depositEvents').doc(lock.get('depositEventId')));
        if(sameBankCopy(paid.data(),event)) return duplicate(paid.id);
        return extraReview('additional_deposit',lock.get('orderId'));
      }
      if (!lock.exists || !["reserved","review"].includes(lock.data().state) || lock.data().version !== 2)
        return extraReview('no_pending_v2_amount');
      const orderRef = db.doc(`bank/topup/topUpOrders/${lock.data().orderId}`);
      const orderSnap = await tx.get(orderRef);
      const existingId=orderSnap.get("collectorReviewId");
      if (existingId) {
        const pending=await tx.get(db.doc('bank/topup/depositEvents/'+existingId));
        if (pending.get('state')==='review_required' && pending.get('reason')==='deadline_elapsed' &&
            receivedAt>=orderSnap.get('createdAt')?.toMillis()) {
          // An expiry and its late receipt are one decision, whichever arrives first.
          tx.update(pending.ref,{...event,verifiedCollector:true,held:false,reason:'late_receipt',
            receiptId:eventId,receiptAt:FieldValue.serverTimestamp()});
          tx.create(copyRef,{eventId:existingId,createdAt:FieldValue.serverTimestamp()});
          return {state:'review_required',reason:'late_receipt',eventId:existingId};
        }
        if(sameBankCopy(pending.data(),event)) return duplicate(existingId);
        return extraReview('additional_deposit',orderRef.id);
      }
      const review = reason => {
        tx.create(eventRef, { ...event, orderId: orderRef.id, verifiedCollector:true, state: "review_required", reason, createdAt: FieldValue.serverTimestamp() });
        if (orderSnap.exists) tx.update(orderRef, { collectorReviewId: eventId });
        return { state: "review_required", reason };
      };
      const order = orderSnap.data();
      if (!order || order.version !== 2) return review("order_expired");
      // 재사용된 금액은 현재 주문이 열린 뒤 수신한 알림만 연결한다.
      if (event.receivedAt < (order.createdAt?.toMillis?.() || Date.now())) {
        if (previous?.eventId) {
          const paid=await tx.get(db.collection('bank/topup/depositEvents').doc(previous.eventId));
          if(sameBankCopy(paid.data(),event)) return duplicate(previous.eventId);
        }
        tx.create(eventRef, { ...event, state: "review_required", reason: "received_before_order", createdAt: FieldValue.serverTimestamp() });
        return { state: "review_required", reason: "received_before_order" };
      }
      if (order.status !== "pending" || order.expiresAt?.toMillis?.() <= Date.now()) {
        return review(ambiguousDeposit(previous, event) ? "possible_duplicate" : "order_expired");
      }
      if (event.receivedAt >= order.expiresAt.toMillis()) {
        return review("received_after_deadline");
      }
      const validTest = order.test === true && Number(order.requestedPoints) === amount && amount >= MIN_TEST_TRANSFER && amount <= MAX_TOPUP_DISCOUNT;
      if (Number(order.transferAmount) !== amount || !Number.isSafeInteger(Number(order.requestedPoints)) || (!validTest && (Number(order.requestedPoints) < 1000 || Number(order.requestedPoints) > MAX_TOPUP_CART_TOTAL))) {
        tx.set(eventRef, { ...event, orderId: orderRef.id, state: "review_required", reason: "invalid_order", createdAt: FieldValue.serverTimestamp() });
        return { state: "review_required", reason: "invalid_order" };
      }
      if (ambiguousDeposit(previous, event)) return review("possible_duplicate");
      // Preserve a real deposit received during a shutdown for reconciliation after reopening.
      const site = await tx.get(db.doc("info/site"));
      if (site.get("systemOpen") === false) return review("system_closed");
      if (site.get("topupEnabled") === false || site.get("autoTopupEnabled") === false) return review("topup_paused");
      const userSnap = await readProfile(db, order.uid, tx);
      if (!userSnap.exists || userSnap.get("withdrawalId")) return review("withdrawal_pending");
      if (userSnap.get("status") !== "active") return review("account_suspended");
      if (!autoTopupRoles.includes(normalizeRole(userSnap.get("role")))) return review("role_changed");
      recordDepositPayment(tx, amount, orderRef.id, eventId, event, {newReceipt:true});
      tx.update(userSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(userSnap.data().balance || 0) + Number(order.requestedPoints), lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
      tx.update(orderRef, { status: "paid", paidAt: FieldValue.serverTimestamp(), depositEventId: eventId, transactionId: transactionRef.id });
      tx.update(lockRef, { state: "paid", depositEventId: eventId, reuseAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      tx.set(db.doc(`bank/topup/topUpUserLocks/${order.uid}`), { state: "paid", itemId: orderRef.id, reuseAfter: Timestamp.fromMillis(Date.now()), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.create(transactionRef, { type: "topup", uid: order.uid, amount: Number(order.requestedPoints), cashAmount: amount, subsidyAmount: Number(order.subsidyAmount || 0), memo: order.test === true ? "운영 계좌 입금 자동 확인(1원 테스트)" : "운영 계좌 입금 자동 확인", participantUids: [order.uid], processedBy: `collector:${deviceId}`, topUpOrderId: orderRef.id, depositEventId: eventId, createdAt: FieldValue.serverTimestamp() });
      tx.create(eventRef, { ...event, orderId: orderRef.id, transactionId: transactionRef.id, state: "paid", createdAt: FieldValue.serverTimestamp() });
      return { state: "paid", orderId: orderRef.id, transactionId: transactionRef.id, uid: order.uid, requestedPoints: Number(order.requestedPoints), transferAmount: amount };
    }
    return processEvent();
  });
  // Use the same event ID for transient retries. Only the transaction may
  // authorize a credit, even if the response to a prior commit was lost.
  const until=Date.now()+24000;
  const result = await inOrder(db,'deposit:'+amount,async ()=>{
    for(let attempt=0;;attempt++){
      try { return [await commit()]; }
      catch(error) {
        if(![10,4,14].includes(error.code))throw error;
        if(attempt>=2 || Date.now()+1500>=until)
          throw new HttpsError('aborted','입금 확인을 다시 시도합니다.');
        await new Promise(resolve=>setTimeout(resolve,100*2**attempt+crypto.randomInt(100)));
      }
    }
  },{uid:request.auth.uid,orderId:eventId},24000);
  await safeRtdbLog(`audit/transactions/collector/deposits/${eventId}`, { ...result, actorUid:request.auth.uid, amount, deviceId, receivedAt, at: Date.now() });
  return { eventId, ...result };
});

// V2 충전 주문만 반환한다. 구형 경로는 배포된 이전 수집기와의 호환성을 위해
// 남아 있으나, 현재 관리자 화면과 수집기 앱은 이 목록을 사용한다.
export const listPendingTopUpOrdersV2 = operationalCall('listPendingTopUpOrdersV2',{ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, collectorRoles);
  if(request.data?.exportPage || request.data?.countsOnly) {
    await requireActiveRole(request,['admin1']);
    const events=db.collection('bank/topup/depositEvents');
    if(request.data.exportPage) {
      const cursor=request.data.after || '';
      if(typeof cursor!=='string' || !/^[\w-]{0,160}$/.test(cursor))
        throw new HttpsError('invalid-argument','내보내기를 다시 시작하세요.');
      const query=events.orderBy(FieldPath.documentId());
      const page=await (cursor?query.startAfter(cursor):query).limit(151).get();
      const docs=page.docs.slice(0,150);
      const ids=[...new Set(docs.map(d=>d.get('transactionId')).filter(Boolean))];
      const payments=new Map();
      if(ids.length) {
        const ledger=db.collection('bank/ledger/transactions');
        const entries=await db.getAll(...ids.flatMap(id=>[ledger.doc(id),ledger.doc('correct-'+sha256(id))]));
        for(const doc of entries) payments.set(doc.id,doc.data());
      }
      const rows=docs.map(d=>{
        const e=d.data(), id=e.transactionId || '';
        const tx=payments.get(id), correction=payments.get('correct-'+sha256(id));
        return {eventId:d.id,orderId:e.orderId||e.relatedOrderId||'',transactionId:id,
          createdAt:e.createdAt?.toMillis?.()||null,receivedAt:e.receivedAt||null,
          amount:e.amount||0,reason:e.reason||'',
          state:e.state==='review_required' && e.held?'held':e.state,
          credited:tx?.type==='topup'?tx.amount:0,
          corrected:correction?.type==='topup_correction'?correction.amount:0};
      });
      await safeRtdbLog('audit/transactions/collector/exports/'+crypto.randomUUID(),
        {event:'deposit_csv',actorUid:request.auth.uid,count:rows.length,at:Date.now()});
      return {rows,next:page.size>150?docs.at(-1).id:null};
    }
    const [open,waiting,pending,devices]=await Promise.all([
      events.where('state','==','review_required').select('held','reason','amount').get(),
      topupQueues.where('status','==','waiting').where('expiresAt','>',Timestamp.now()).count().get(),
      topupOrders.where('status','==','pending').where('expiresAt','>',Timestamp.now()).count().get(),
      deviceStatus(db)
    ]);
    const review=open.docs.map(d=>d.data()),heldCount=review.filter(r=>r.held).length;
    const active=devices.filter(d=>d.status!=='inactive');
    const noReceipt=['deadline_elapsed','unregistered_source'];
    return {newCount:review.length-heldCount,heldCount,pending:pending.data().count,waiting:waiting.data().count,
      expired:review.filter(r=>['deadline_elapsed','order_expired','late_receipt','received_after_deadline'].includes(r.reason)).length,
      ambiguous:review.filter(r=>['possible_duplicate','additional_deposit'].includes(r.reason)).length,
      unresolved:review.reduce((n,r)=>n+(noReceipt.includes(r.reason)?0:Number(r.amount||0)),0),
      online:active.filter(d=>d.status==='online').length,active:active.length};
  }
  const pageSize=25;
  const {ordersAfter='',reviewsAfter=''}=request.data || {};
  if (typeof ordersAfter!=='string' || typeof reviewsAfter!=='string' ||
      !/^[\w-]{0,160}$/.test(ordersAfter) || (reviewsAfter && !/^[0-3]:[\w-]{1,160}$/.test(reviewsAfter))) {
    throw new HttpsError("invalid-argument","목록을 새로고침하세요.");
  }
  const {studentId=''}=request.data || {};
  if(typeof studentId!=='string' || (studentId && !/^\d{4}$/.test(studentId)))
    throw new HttpsError('invalid-argument','학번 네 자리를 입력하세요.');
  let open=topupOrders.where("status","==","pending").where("version","==",2);
  let studentOrders;
  if(studentId) {
    const matches=await db.collection("users").where("studentId","==",studentId).select("uid").limit(2).get();
    if(matches.size!==1) return {orders:[],reviews:[],orderCount:0,reviewCount:0,heldCount:0,newCount:0,ordersNext:null,reviewsNext:null};
    const uid=matches.docs[0].get("uid") || matches.docs[0].id;
    studentOrders=topupOrders.where("uid","==",uid);
    open=open.where("uid","==",uid);
  }
  const ordered=open.orderBy(FieldPath.documentId());
  const [pending, total, reviewIndex, site, linked]=await Promise.all([
    (ordersAfter ? ordered.startAfter(ordersAfter) : ordered).limit(pageSize+1).get(),
    open.count().get(),
    // Older unmatched events lack orderId. An orderBy('orderId') would silently drop them.
    db.collection("bank/topup/depositEvents").where("state","==","review_required").select("orderId","held").get(),
    db.doc("info/site").get(),
    studentOrders?.select().get()
  ]);
  const ids=linked && new Set(linked.docs.map(d=>d.id));
  const visible=ids ? reviewIndex.docs.filter(d=>ids.has(d.get('orderId'))) : reviewIndex.docs;
  const heldCount=visible.filter(d=>d.get('held')).length;
  const filter=request.data?.reviewFilter;
  const filtered=visible.filter(d=>filter==='held'?d.get('held'):filter==='new'?!d.get('held'):true);
  const byPriority=filtered.map(doc=>({
    key:((doc.get('held') ? 2 : 0)+(doc.get('orderId') ? 0 : 1))+':'+doc.id, ref:doc.ref
  })).filter(item=>item.key>reviewsAfter).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const page=byPriority.slice(0,pageSize);
  const details=page.length ? await db.getAll(...page.map(item=>item.ref)) : [];
  const reviewEvents=details.filter(item=>item.get('state')==='review_required');
  const pendingPage=pending.docs.slice(0,pageSize);
  const orderRefs=new Map(pendingPage.map(item=>[item.id,item]));
  const missingOrderIds=[...new Set(reviewEvents.map(item=>item.get('orderId')).filter(id=>id && !orderRefs.has(id)))];
  if (missingOrderIds.length) {
    const missing=await db.getAll(...missingOrderIds.map(id=>db.collection('bank/topup/topUpOrders').doc(id)));
    for(const item of missing) if(item.exists) orderRefs.set(item.id,item);
  }
  const userIds = [...new Set([...orderRefs.values()].map((item) => String(item.data().uid || "")).filter(Boolean))];
  const users = await readProfiles(db, userIds);
  const userById = new Map(users.filter((item) => item.exists).map((item) => [item.get("uid") || item.id, item.data()]));
  const orderView = (item) => {
    const order = item.data(), user = userById.get(order.uid) || {};
    const accountBlocked = user.status !== "active" || !!user.withdrawalId || !autoTopupRoles.includes(normalizeRole(user.role));
    return { id: item.id, accountBlocked, test:!!order.test, collectorOnly:!!order.test && site.get("topupTestEnabled")!==true, needsReview: Boolean(order.collectorReviewId), uid: order.uid, name: String(user.name || "이름 미등록"), studentId: String(user.studentId || ""), requestedPoints: Number(order.requestedPoints || 0), transferAmount: Number(order.transferAmount || 0), subsidyAmount: Number(order.subsidyAmount || 0), status: order.status, extensionCount: Number(order.extensionCount || 0), createdAt: order.createdAt?.toMillis?.() || null, expiresAt: order.expiresAt?.toMillis?.() || null };
  };
  const orders = pendingPage.map(orderView);
  const reviews = reviewEvents.map((item) => {
    const event = item.data(), order = event.orderId ? orderRefs.get(event.orderId) : null;
    return { id: item.id, extraReview:!!event.extraReview, relatedOrderId:event.relatedOrderId||null, receiptId:event.receiptId || null, held:!!event.held, note:event.reviewNote || "", verifiedCollector:event.verifiedCollector===true, orderId: String(event.orderId || ""), amount: Number(event.amount || 0), receivedAt: Number(event.receivedAt || 0) || null, sourcePackage: String(event.sourcePackage || ""), reason: String(event.reason || "unknown"), createdAt: event.createdAt?.toMillis?.() || null, order: order ? orderView(order) : null };
  });
  return {orders,reviews,orderCount:total.data().count,reviewCount:filtered.length,heldCount,newCount:visible.length-heldCount,
    ordersNext:pending.size>pageSize ? pendingPage.at(-1).id : null,
    reviewsNext:byPriority.length>pageSize ? page.at(-1).key : null};
});

export const confirmTopUpOrderV2 = operationalCall('confirmTopUpOrderV2',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const checker = await requireActiveRole(request, collectorRoles);
  const orderId = String(request.data?.orderId || "").trim();
  const confirmedAmount = positiveInteger(request.data?.confirmedAmount, "확인 금액");
  if (!orderId || orderId.length > 160) throw new HttpsError("invalid-argument", "충전 요청을 찾을 수 없습니다.");
  const orderRef = db.doc(`bank/topup/topUpOrders/${orderId}`), eventRef = db.doc(`bank/topup/depositEvents/manual-${orderId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    await requireActiveRole(request, collectorRoles,tx);
    const [orderSnap, eventSnap] = await Promise.all([tx.get(orderRef), tx.get(eventRef)]);
    if (eventSnap.exists) return { state: "already_confirmed", transactionId: eventSnap.data().transactionId || null };
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.status === "expired" || (order.status === "pending" && order.expiresAt?.toMillis() <= Date.now())) {
      if (order.status === "pending") markExpired(tx,orderRef,order,await tx.get(db.doc('bank/topup/topupAmountLocks/'+order.transferAmount)));
      return {state:"expired_unpaid"};
    }
    if (order.status === "cancelled") return { state: "cancelled_unpaid" };
    if (order.status === "paid" && order.transactionId) return { state: "already_confirmed", transactionId: order.transactionId };
    if (order.status !== "pending") throw new HttpsError("failed-precondition","충전 상태를 다시 확인하세요.");
    if (Number(order.transferAmount) !== confirmedAmount || order.expiresAt?.toMillis?.() <= Date.now()) throw new HttpsError("failed-precondition", "입금 기한이 지났거나 은행 거래내역의 금액이 다릅니다.");
    const userSnap = await readProfile(db, order.uid, tx);
    if (!userSnap.exists || userSnap.data().status !== "active" || !autoTopupRoles.includes(normalizeRole(userSnap.data().role))) throw new HttpsError("failed-precondition", "충전 대상 계정을 사용할 수 없습니다.");
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${confirmedAmount}`), requestedPoints = Number(order.requestedPoints);
    const lock = await tx.get(lockRef);
    if (lock.get("state") !== "reserved" || lock.get("orderId") !== orderId) {
      throw new HttpsError("failed-precondition", "이 충전 요청에 배정된 고유 입금액을 확인할 수 없습니다.");
    }
    if (order.collectorReviewId) throw new HttpsError("failed-precondition", "이미 접수된 알림이 있습니다. 입금 알림 검토에서 은행 거래내역과 대조하세요.");
    const site = await tx.get(db.doc("info/site"));
    if (site.get("systemOpen") === false || site.get("topupEnabled") === false) throw new HttpsError("failed-precondition","충전이 중지되었습니다.");
    if (order.test && site.get("topupTestEnabled")!==true) throw new HttpsError("failed-precondition","종료된 테스트 충전은 등록된 입금 확인기의 알림이 필요합니다.");
    if (userSnap.get("withdrawalId")) throw new HttpsError("failed-precondition","탈퇴 처리 중인 계정입니다.");
    recordDepositPayment(tx, confirmedAmount, orderId, eventRef.id);
    tx.update(userSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(userSnap.data().balance || 0) + requestedPoints, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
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
export const resolveTopUpReviewV2 = operationalCall('resolveTopUpReviewV2',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  const checker = await requireActiveRole(request, collectorRoles);
  // A dismissal must also fail closed on an older server that only accepts eventId.
  const decision=request.data?.decision || "confirm";
  if (!["confirm","distinct","duplicate","hold","close"].includes(decision)) throw new HttpsError("invalid-argument","검토 방법을 확인하세요.");
  const dismiss = decision === "duplicate", nonPayment=["hold","close"].includes(decision);
  const eventId = String((nonPayment ? request.data.reviewEventId : dismiss ? request.data?.duplicateEventId : request.data?.eventId) || "").trim();
  if (!/^[a-f0-9]{64}$/.test(eventId)) throw new HttpsError("invalid-argument", "입금 검토 기록을 찾을 수 없습니다.");
  const eventRef = db.doc(`bank/topup/depositEvents/${eventId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const result = await db.runTransaction(async (tx) => {
    const actor=await requireActiveRole(request, collectorRoles,tx);
    const eventSnap = await tx.get(eventRef);
    if (!eventSnap.exists) throw new HttpsError("not-found", "입금 검토 기록을 찾을 수 없습니다.");
    const event = eventSnap.data();
    if (event.receiptId && request.data.receiptId!==event.receiptId && event.state==='review_required')
      throw new HttpsError('aborted','새 입금 알림이 도착했습니다. 새로고침 후 다시 확인하세요.');
    if (nonPayment) {
      const note=String(request.data.reason || '').trim();
      if (!note || note.length>160) throw new HttpsError("invalid-argument","처리 사유를 160자 이내로 입력하세요.");
      if (event.state==='closed_unpaid') return {state:'closed_unpaid'};
      if (event.state!=='review_required') throw new HttpsError("failed-precondition","이미 처리된 알림입니다.");
      const close=decision==='close';
      const linked=event.orderId ? await tx.get(db.collection("bank/topup/topUpOrders").doc(event.orderId)) : null;
      if (close && linked?.exists && linked.get('status')!=='paid' && actor.role!=='admin1') {
        throw new HttpsError("permission-denied","충전 요청이 연결된 미지급 종결은 관리자만 가능합니다.");
      }
      // A pending order must not become manually payable by closing its review.
      if (close && linked?.get('status')==='pending' && linked.get('collectorReviewId')===eventId) {
        throw new HttpsError("failed-precondition","진행 중인 신청입니다. 보류 후 신청 취소 또는 기한 만료 처리가 끝나면 종결하세요.");
      }
      if(close && event.extraReview) {
        if(actor.role!=='admin1') throw new HttpsError('permission-denied','추가 입금 종결은 관리자만 가능합니다.');
        tx.update(db.doc('bank/topup/topupAmountLocks/'+event.amount),{extraReviews:FieldValue.arrayRemove(eventId)});
      }
      if (close && linked?.get('collectorReviewId')===eventId) {
        const slot=await tx.get(db.doc('bank/topup/topupAmountLocks/'+event.amount));
        if(slot.get('orderId')===linked.id && ['review','reserved'].includes(slot.get('state')))
          tx.update(slot.ref,{state:'released',reviewId:FieldValue.delete(),reuseAfter:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
        tx.update(linked.ref,{collectorReviewId:FieldValue.delete()});
      }
      tx.update(eventRef,{state:close?'closed_unpaid':'review_required',held:!close,reviewNote:note,
        reviewedBy:request.auth.uid,reviewedAt:FieldValue.serverTimestamp()});
      return {state:close?'closed_unpaid':'held',orderId:event.orderId || null};
    }
    if(event.reason==='unregistered_source' || event.extraReview)
      throw new HttpsError('failed-precondition','출처 미확인 또는 별도 대조가 필요한 입금입니다. 직접 지급할 수 없습니다.');
    if (event.state === "duplicate" && dismiss) return { state: "duplicate", orderId: event.orderId };
    if (event.state === "paid") return { state: "already_confirmed", transactionId: event.transactionId || null };
    if (event.state !== "review_required" || !event.orderId) throw new HttpsError("failed-precondition", "이 입금 기록은 자동으로 연결할 수 없습니다. 은행 거래내역을 보관하고 기부 부스에 문의해 주세요.");
    const orderRef = db.doc(`bank/topup/topUpOrders/${event.orderId}`), orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "연결된 충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.status === "paid") return { state: "already_confirmed", transactionId: order.transactionId || null };
    if (order.collectorReviewId && order.collectorReviewId !== eventId) {
      throw new HttpsError("failed-precondition", "이 주문에 연결된 대표 입금 알림을 확인하세요.");
    }
    if (dismiss && event.reason !== "possible_duplicate") throw new HttpsError("failed-precondition", "중복 의심 알림만 미지급 처리할 수 있습니다.");
    if (event.reason === "possible_duplicate") {
      if (dismiss) {
        const slot=await tx.get(db.doc('bank/topup/topupAmountLocks/'+event.amount));
        if (slot.get('orderId')===orderRef.id && slot.get('state')==='review')
          tx.update(slot.ref,{state:'released',reviewId:FieldValue.delete(),reuseAfter:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
        tx.update(eventRef, {state:"duplicate", reviewedBy:request.auth.uid, reviewedAt:FieldValue.serverTimestamp()});
        tx.update(orderRef, {collectorReviewId: FieldValue.delete()});
        return {state:"duplicate", orderId:orderRef.id};
      }
      if (request.data?.decision !== "distinct") throw new HttpsError("failed-precondition", "이전 입금과 다른 별도 거래임을 은행 내역에서 확인하세요.");
    }
    if (!["pending", "expired", "cancelled"].includes(order.status) || Number(order.transferAmount) !== Number(event.amount)) throw new HttpsError("failed-precondition", "충전 요청 상태 또는 입금 금액이 일치하지 않습니다.");
    const createdAt = order.createdAt?.toMillis?.() || 0, expiresAt = order.expiresAt?.toMillis?.() || 0, receivedAt = Number(event.receivedAt || 0);
    if (event.reason==='deadline_elapsed') {
      if (actor.role!=='admin1' || order.status!=='expired' || order.collectorReviewId!==eventId ||
          request.data.confirmedAmount!==event.amount)
        throw new HttpsError('failed-precondition','관리자가 실제 은행 입금액을 확인해야 합니다.');
    } else if (!createdAt || !expiresAt || !receivedAt || receivedAt < createdAt ||
        (receivedAt > expiresAt + NOTIFICATION_CLOCK_SKEW_MS && !(event.verifiedCollector && order.collectorReviewId===eventId))) throw new HttpsError("failed-precondition", "입금 알림 시각이 요청 유효 시간과 맞지 않습니다.");
    const site = await tx.get(db.doc("info/site"));
    if (site.get("systemOpen") === false || site.get("topupEnabled") === false) throw new HttpsError("failed-precondition","충전이 중지되었습니다.");
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${Number(event.amount)}`), userLockRef = db.doc(`bank/topup/topUpUserLocks/${order.uid}`);
    const [userSnap, lockSnap, userLockSnap] = await readProfiles(db, [order.uid], tx, lockRef, userLockRef);
    if (!userSnap.exists || userSnap.data().status !== "active" || !autoTopupRoles.includes(normalizeRole(userSnap.data().role))) throw new HttpsError("failed-precondition", "충전 대상 계정을 사용할 수 없습니다.");
    if (order.test && site.get("topupTestEnabled")!==true && !event.verifiedCollector) throw new HttpsError("failed-precondition","등록된 입금 확인기의 확인이 필요합니다.");
    if (userSnap.get("withdrawalId")) throw new HttpsError("failed-precondition","탈퇴 처리 중인 계정입니다.");
    recordDepositPayment(tx, Number(event.amount), orderRef.id, eventId, event);
    tx.update(userSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(userSnap.data().balance || 0) + Number(order.requestedPoints), lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { status: "paid", paidAt: FieldValue.serverTimestamp(), depositEventId: eventId, transactionId: transactionRef.id, confirmedBy: request.auth.uid, confirmationMethod: "late_notification_review" });
    tx.update(eventRef, { state: "paid", transactionId: transactionRef.id, reviewedBy: request.auth.uid, reviewerName: String(checker.name || "").slice(0, 40), reviewedAt: FieldValue.serverTimestamp() });
    if (lockSnap.exists && lockSnap.data().orderId === orderRef.id) tx.update(lockRef, { state: "paid", reviewId:FieldValue.delete(), depositEventId: eventId, reuseAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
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
  const actor = await requireActiveRole(request, [...autoTopupRoles, ...collectorRoles]);
  const orderId = String(request.data?.orderId || "").trim();
  if (!orderId || orderId.length > 160) throw new HttpsError("invalid-argument", "충전 요청을 찾을 수 없습니다.");
  const orderRef = db.doc(`bank/topup/topUpOrders/${orderId}`);
  return db.runTransaction(async (tx) => {
    const site = await tx.get(db.doc("info/site"));
    if (site.get("festivalEnded") === true || site.get("systemOpen") === false || site.get("topupEnabled") === false || site.get("autoTopupEnabled") === false) throw new HttpsError("failed-precondition","자동 충전이 중지되었습니다.");
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists || orderSnap.data().version !== 2) throw new HttpsError("not-found", "충전 요청을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.test && site.get("topupTestEnabled")!==true) throw new HttpsError("failed-precondition","테스트 충전이 종료되었습니다.");
    if (order.uid !== request.auth.uid && !collectorRoles.includes(actor.role)) throw new HttpsError("permission-denied", "본인 충전 요청만 연장할 수 있습니다.");
    if (order.expiresAt.toMillis() <= Date.now()) throw new HttpsError("failed-precondition","입금 기한이 지났습니다.");
    if (order.status !== "pending") throw new HttpsError("failed-precondition", "이미 처리된 충전 요청입니다.");
    if (order.extensionCount >= 1) throw new HttpsError("failed-precondition", "이 충전 요청은 이미 한 번 연장되었습니다.");
    const expiresAt = Timestamp.fromMillis(order.expiresAt.toMillis() + TOPUP_EXTENSION_MS);
    const lockRef = db.doc(`bank/topup/topupAmountLocks/${Number(order.transferAmount)}`);
    const userLockRef = db.doc(`bank/topup/topUpUserLocks/${order.uid}`);
    const [lockSnap, userLockSnap] = await Promise.all([tx.get(lockRef), tx.get(userLockRef)]);
    if (!lockSnap.exists || lockSnap.data().orderId !== orderId || lockSnap.data().state !== "reserved") throw new HttpsError("failed-precondition", "고유 입금 금액 잠금 정보를 확인할 수 없습니다.");
    tx.update(orderRef, { expiresAt, extensionCount: 1, extendedAt: FieldValue.serverTimestamp() });
    tx.update(lockRef, { expiresAt, reuseAfter: expiresAt, updatedAt: FieldValue.serverTimestamp() });
    if (userLockSnap.exists && userLockSnap.data().itemId === orderId) tx.update(userLockRef, { reuseAfter: expiresAt, updatedAt: FieldValue.serverTimestamp() });
    return { expiresAt: expiresAt.toMillis() };
  });
});

// 사용자가 본인의 입금 대기 요청(고유 금액 발급 주문 또는 배정 대기열)을 취소한다.
// 이미 송금했을 수도 있으므로 고유 금액 잠금은 원래 기한까지 그대로 두어 다른 사람에게
// 같은 금액이 발급되지 않게 하고, 늦게 들어온 입금은 입금 확인 담당자가 검토해 지급한다.
export const cancelTopUpRequestV2 = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, autoTopupRoles);
  const orderId = String(request.data?.orderId || "").trim(), queueId = String(request.data?.queueId || "").trim();
  if (Boolean(orderId) === Boolean(queueId) || orderId.length > 160 || queueId.length > 160) throw new HttpsError("invalid-argument", "취소할 충전 요청을 찾을 수 없습니다.");
  const ref = orderId ? db.doc(`bank/topup/topUpOrders/${orderId}`) : db.doc(`bank/topup/topUpOrderQueues/${queueId}`);
  const itemId = orderId || queueId, activeStatus = orderId ? "pending" : "waiting";
  const result = await db.runTransaction(async (tx) => {
    const userLockRef = db.doc(`bank/topup/topUpUserLocks/${request.auth.uid}`);
    const [snap, userLockSnap] = await Promise.all([tx.get(ref), tx.get(userLockRef)]);
    if (!snap.exists || snap.data().uid !== request.auth.uid || (orderId && snap.data().version !== 2)) throw new HttpsError("not-found", "취소할 충전 요청을 찾을 수 없습니다.");
    const item = snap.data();
    if (item.status === "paid") throw new HttpsError("failed-precondition", "이미 충전이 완료되어 취소할 수 없습니다.");
    if (item.status !== activeStatus) return { state: "already_closed", status: item.status };
    if(orderId && item.expiresAt?.toMillis()<=Date.now()) {
      markExpired(tx,ref,item,await tx.get(db.doc('bank/topup/topupAmountLocks/'+item.transferAmount)));
      return {state:'expired_unpaid'};
    }
    tx.update(ref, { status: "cancelled", cancelledAt: FieldValue.serverTimestamp() });
    if (userLockSnap.exists && userLockSnap.data().itemId === itemId) tx.update(userLockRef, { state: "cancelled", updatedAt: FieldValue.serverTimestamp() });
    return { state: "cancelled" };
  });
  await safeRtdbLog(`audit/transactions/collector/${orderId ? "orders" : "queues"}/${itemId}`, { event: "cancelled_by_user", uid: request.auth.uid, state: result.state, at: Date.now() });
  return result;
});

// Hold the slot until a reviewer reconciles the bank statement. Look ahead
// one interval so an on-time invocation can notify at the actual deadline.
const expiredTopup=()=>({status:'expired',expiredAt:FieldValue.serverTimestamp(),expiryNotice:'pending'});

function markExpired(tx,ref,item,slot) {
  const patch=expiredTopup();
  if(slot?.get('orderId')===ref.id && slot.get('state')==='reserved') {
    const id=item.collectorReviewId || sha256('timeout|'+ref.id);
    if(!item.collectorReviewId) {
      tx.create(db.doc('bank/topup/depositEvents/'+id),{
        orderId:ref.id,amount:item.transferAmount,state:'review_required',reason:'deadline_elapsed',
        createdAt:FieldValue.serverTimestamp()
      });
    }
    patch.collectorReviewId=id;
    tx.update(slot.ref,{state:'review',reviewId:id,updatedAt:FieldValue.serverTimestamp()});
  }
  tx.update(ref,patch);
}

async function expireDue(ref,status,offerDeadline) {
  return db.runTransaction(async tx=>{
    const current=await tx.get(ref), item=current.data(), now=Timestamp.now();
    if(!item || item.status!==status || !(item.expiresAt?.toMillis()<=now.toMillis())) return false;
    if(offerDeadline!==undefined && (!item.offeredAt || item.expiresAt.toMillis()!==offerDeadline)) return false;
    const owner=item.uid ? await tx.get(topupLocks.doc(item.uid)) : null;
    const slot=status==='pending' && item.transferAmount
      ? await tx.get(db.doc('bank/topup/topupAmountLocks/'+item.transferAmount)) : null;
    if(owner?.get('itemId')===ref.id) tx.update(owner.ref,{state:'expired',reuseAfter:now,updatedAt:FieldValue.serverTimestamp()});
    if(status==='pending') markExpired(tx,ref,item,slot);
    else tx.update(ref,{status:'expired',expiredAt:FieldValue.serverTimestamp()});
    return true;
  });
}

export const expireStaleTopUpRequests = onSchedule({
  region:REGION,schedule:'every 1 minutes',timeZone:'Asia/Seoul',timeoutSeconds:150
},async event=>{
  const now=Timestamp.now();
  const horizon=Timestamp.fromMillis(now.toMillis()+(event?.scheduleTime ? 95000 : 0));
  const [orders,queues,unsent,waiting]=await Promise.all([
    topupOrders.where('status','==','pending').where('expiresAt','<=',horizon).limit(1000).get(),
    topupQueues.where('status','==','waiting').where('expiresAt','<=',now).limit(500).get(),
    topupOrders.where('expiryNotice','==','pending').limit(500).get(),
    topupQueues.where('status','==','waiting').select('requestedPoints').get()
  ]);
  const operations=[
    ()=>checkCollectorHealth(db),
    ()=>checkServiceHealth(db,alertAdministrators).catch(()=>console.warn('service_health_check_failed')),
    ...unsent.docs.map(d=>()=>notifyTopupExpiry(db,d.ref)),
    ...[...new Set(waiting.docs.map(d=>d.get('requestedPoints')))].map(total=>()=>offerAvailable(total)),
    ...queues.docs.map(d=>()=>expireDue(d.ref,'waiting')),
    ...orders.docs.flatMap(d=>{
      const until=d.get('expiresAt').toMillis();
      const jobs=[];
      if(event?.scheduleTime && until>now.toMillis() && !d.get('test'))
        jobs.push({at:until-30000,run:()=>topupNotice(db,d.ref,'warning',until)});
      if(until<=now.toMillis()+65000) jobs.push({at:until,run:async()=>{
        if(await expireDue(d.ref,'pending')) await notifyTopupExpiry(db,d.ref);
      }});
      return jobs;
    }).sort((a,b)=>a.at-b.at).map(job=>async()=>{
      const delay=job.at-Date.now();
      if(delay>0) await new Promise(resolve=>setTimeout(resolve,delay));
      await job.run();
    })
  ];
  let failed=0;
  // The query returns deadlines in ascending order. Bound active workers so
  // one burst of expired orders cannot exhaust the connection pool.
  let index=0;
  async function worker() {
    while(index<operations.length) {
      try { await operations[index++](); }
      catch(error) { failed++; logger.warn('Top-up expiry retry required',{code:String(error.code||'unknown')}); }
    }
  }
  await Promise.all(Array.from({length:Math.min(24,operations.length)},worker));
  logger.info('Top-up deadline sweep',{orders:orders.size,queues:queues.size,retries:unsent.size,failed});
});

// QR 결제와 관리자 충전은 클라이언트 쓰기 규칙이 아니라 이 트랜잭션만 사용한다.
export const processOrderPayment = operationalCall('processOrderPayment',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true , timeoutSeconds: 120 }, async (request) => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, paymentRoles);
  if (request.data?.action==='donate') return submitDonation(db,request);
  const orderId = String(request.data?.orderId || "").trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(orderId)) throw new HttpsError("invalid-argument", "주문 QR 정보를 확인할 수 없습니다.");
  const orderRef = db.doc(`bank/checkout/orders/${orderId}`), transactionRef = db.collection("bank/ledger/transactions").doc();
  const routing = await orderRef.get();
  if (!routing.exists) throw new HttpsError("not-found","주문을 찾을 수 없습니다.");
  const {shopUid,festivalBoothId:boothId,source}=routing.data();
  if(!shopUid) throw new HttpsError('failed-precondition','상점 계정을 확인하세요.');
  return inOrder(db,'payment:'+shopUid,payGroup,{
    uid:request.auth.uid,request,orderId,orderRef,transactionRef,shopUid,boothId,source,
    groupKey:JSON.stringify([boothId,source])
  }).catch(async error => {
    if (![10, 4, 14, 'aborted', 'deadline-exceeded', 'unavailable'].includes(error.code)) throw error;
    const latest = await orderRef.get();
    if (latest.get('status') === 'paid' && latest.get('payerUid') === request.auth.uid) {
      return {ok:true, alreadyPaid:true, transactionId:latest.get('transactionId') ?? null,...reservationReceipt(latest.data())};
    }
    throw new HttpsError('aborted','결제가 몰리고 있습니다. 같은 주문으로 다시 확인해 주세요.');
  });
});

// All reads for a payment group must finish before the first ticket is written.
async function snapshots(tx, refs) {
  const unique=[...new Map(refs.map(ref=>[ref.path,ref])).values()];
  const docs=unique.length ? await tx.getAll(...unique) : [];
  const byPath=new Map(docs.map(doc=>[doc.ref.path,doc]));
  return ref=>byPath.get(ref.path);
}

async function readGroupProfiles(tx,uids,extra) {
  const unique=[...new Set(uids)];
  const lookup=await snapshots(tx,[db.doc('info/site'), ...unique.map(uid=>routeRef(db,uid)), ...extra]);
  const profile=uid=>db.collection('users').doc(lookup(routeRef(db,uid)).get('profileId') || uid);
  const accounts=await snapshots(tx,unique.map(profile));
  function user(uid) {
    const doc=accounts(profile(uid));
    if (doc.exists && (doc.get('uid') || doc.id)!==uid) throw new HttpsError('failed-precondition','계정 경로를 다시 확인하세요.');
    return doc;
  }
  return {lookup,user,site:lookup(db.doc('info/site'))};
}

function reservationReceipt(order) {
  return order.reservationId ? {reservationId:order.reservationId,reservationNo:order.reservationNo} : {};
}

async function payGroup(jobs) {
  return db.runTransaction(async tx=>{
    const {shopUid,boothId,source}=jobs[0];
    const boothRef=boothId ? db.collection('info/booths/items').doc(boothId) : null;
    const refs=jobs.map(job=>job.orderRef);
    for (const {request} of jobs) {
      const proofRef=grantRef(db,request.data?.approval);
      if (proofRef) refs.push(proofRef);
    }
    if(boothRef) {
      refs.push(boothRef);
      for(const {uid} of jobs) {
        if(source==='boothReservation') refs.push(db.doc('reservation/'+boothId+'/bookingLimits/'+uid));
        else refs.push(db.doc('reservation/'+boothId+'/customerTickets/'+uid));
      }
    }
    const council=['settings/event','settings/onsiteQr','counters/queue','counters/reservation'].map(p=>db.doc('reservation/council/'+p));
    if(source==='councilOnsite') refs.push(...council);
    const {lookup,user,site}=await readGroupProfiles(tx,[shopUid,...jobs.map(job=>job.uid)],refs);
    const live=boothRef && source!=='boothReservation' ? jobs.map(job=>lookup(db.doc('reservation/'+boothId+'/customerTickets/'+job.uid)).get('rowId')).filter(Boolean) : [];
    const existing=await snapshots(tx,live.map(id=>db.doc('reservation/'+boothId+'/tickets/'+id)));
    const booth=boothRef ? lookup(boothRef).data() : null;
    const initial=booth?.lastNumber || 0;
    const ctx={lookup,existing,user,site,booth,boothRef,shop:user(shopUid),total:0,serials:0};
    if(source==='councilOnsite') ctx.council=council.map(lookup);
    const results=[];
    for(const job of jobs) results.push(await payOne(tx,ctx,job));
    if(ctx.total) tx.update(ctx.shop.ref,{balanceVersion:FieldValue.increment(1), balance:Number(ctx.shop.get('balance')||0)+ctx.total,lastTransactionId:ctx.lastId,updatedAt:FieldValue.serverTimestamp()});
    if(booth && booth.lastNumber>initial) tx.update(boothRef,{lastNumber:booth.lastNumber});
    if(ctx.serials) {
      for(const counter of ctx.council.slice(2))
        tx.set(counter.ref,{value:(counter.get('value')||0)+ctx.serials},{merge:true});
    }
    return results;
  },{maxAttempts:4});
}

async function payOne(tx,ctx,{request,orderId,orderRef,transactionRef,shopUid,boothId,source}) {
    const orderSnap = ctx.lookup(orderRef);
    if (!orderSnap.exists) throw new HttpsError("not-found", "주문을 찾을 수 없습니다.");
    const order = orderSnap.data();
    if (order.shopUid!==shopUid || order.festivalBoothId!==boothId || order.source!==source) throw new HttpsError('failed-precondition','주문 정보가 변경되었습니다.');
    if (order.bookingUid && order.bookingUid !== request.auth.uid) throw new HttpsError('permission-denied','본인 예약만 결제할 수 있습니다.');
    if (order.status === "paid") {
      if (order.payerUid !== request.auth.uid) throw new HttpsError("already-exists", "이미 다른 사용자가 결제한 주문입니다.");
      return { ok: true, alreadyPaid: true, transactionId: order.transactionId ?? null, ...reservationReceipt(order) };
    }
    if (order.shopUid === request.auth.uid || order.status !== "pending" || !(order.expiresAt?.toMillis?.() > Date.now())) throw new HttpsError("failed-precondition", "주문 QR이 만료되었거나 사용할 수 없습니다.");
    const payerSnap=ctx.user(request.auth.uid), shopSnap=ctx.shop, configSnap=ctx.site;
    checkSession(payerSnap.data(),request.auth);
    if (payerSnap.get('withdrawalId') || !paymentRoles.includes(normalizeRole(payerSnap.data()?.role)) || hasBoothSession(payerSnap.data(), request.auth)) throw new HttpsError("permission-denied", "일반 모드에서 결제하세요.");
    if (order.source === "kiosk") throw new HttpsError("failed-precondition","운영이 종료된 키오스크 주문입니다.");
    const config = configSnap.exists ? configSnap.data() : {};
    const amount = Number(order.amount);
    const paymentBooth=order.source==='councilOnsite' || order.shopUid===RESERVATION_MERCHANT_UID ? 'council' : order.festivalBoothId;
    if (paymentBooth && config.paymentStops?.[paymentBooth]===true)
      throw new HttpsError('failed-precondition','이 부스는 결제가 일시 중지되었습니다.');
    // 예약 결제가 아닌 주문은 모두 현장 QR 주문이다. 설정값이 없으면 켜진 것으로 본다.
    if (order.source !== 'boothReservation' && config.onsitePaymentsEnabled === false)
      throw new HttpsError('failed-precondition','현장 결제가 중지되었습니다.');
    const freeBoothOrder = order.amount === 0 && order.source !== "councilOnsite" && order.festivalBoothId && order.items?.length > 0 &&
      order.items.every(item => item.price === 0 && Number.isSafeInteger(item.quantity) && item.quantity > 0);
    if (config.festivalEnded === true || config.systemOpen === false || config.paymentsEnabled === false || (order.source === "boothReservation" && config.reservationsEnabled === false) || !Number.isSafeInteger(amount) || (!freeBoothOrder && amount < Number(config.minPayment || 1)) || amount > Number(config.maxPayment || 1000000)) throw new HttpsError("failed-precondition", "현재 결제할 수 없는 주문입니다.");
    if (!payerSnap.exists || payerSnap.data().status !== "active" || Number(payerSnap.data().balance || 0) < amount) throw new HttpsError("failed-precondition", "포인트 잔액이 부족합니다.",{bsCode:"PAY-01"});
    if (!shopSnap.exists || shopSnap.data().status !== "active" || !shopSnap.get("systemMerchant") || !["settlement","shop","booth"].includes(shopSnap.get("role"))) throw new HttpsError("failed-precondition", "상점 계정을 사용할 수 없습니다.");
    const proofRef=grantRef(db,request.data?.approval);
    requireApproval(tx,proofRef ? ctx.lookup(proofRef) : null,payerSnap.data(),request.auth.uid,orderRef.path,amount);
    let waitRowId;
    if (order.source === "councilOnsite") {
      const root = "reservation/council";
      const [settings, policy, queue, serial] = ctx.council;
      const paused = key => councilPauseActive(settings.data(), key);
      if (order.shopUid !== RESERVATION_MERCHANT_UID || payerSnap.get("withdrawalId") || policy.get("onsiteQrEnabled") !== true ||
          settings.get("breakActive") === true || paused("all") || order.items.some(item=>paused(item.menuId))) {
        throw new HttpsError("failed-precondition","학생회 현장 QR 결제가 중지되었습니다.");
      }
      ctx.serials++;
      const queueOrder = (queue.get("value") || 0) + ctx.serials, number = (serial.get("value") || 0) + ctx.serials;
      waitRowId=reservationCode('council-food',number);
      const ticket = db.doc(root+"/tickets/"+waitRowId);
      tx.create(ticket,{boothId:'council-food',reservationId:waitRowId,reservationNo:waitRowId,studentIdNormalized:payerSnap.get("studentId") || "",
        studentName:payerSnap.get("name") || "",customerUid:request.auth.uid,menuId:order.items[0].menuId,menuName:order.productName,
        menuPrice:amount,items:order.items,itemCount:order.quantity,queueOrder,currentStatus:"waiting",holdCount:0,
        paymentMethod:"onsite",paymentStatus:"paid",paymentTransactionId:transactionRef.id,currentAction:"payment_confirmed",
        actionVersion:1,createdAt:FieldValue.serverTimestamp(),paidAt:FieldValue.serverTimestamp()});
    }
    if (order.festivalBoothId) {
      const {boothRef,booth}=ctx;
      if (!booth || booth.archived || booth.merchantUid !== order.shopUid) throw new HttpsError('failed-precondition', '부스 결제 정보를 확인하세요.');
      const lines = order.items ?? [{name:order.productName,price:order.amount}];
      const products = catalogProducts(booth.products);
      const matched = lines.map(line=>line.productId
        ? products.find(item=>item.productId===line.productId)
        : legacyMatch(products,line));
      const blocked = lines.some((line,i) => {
        if (line.productId) return !matched[i] || matched[i].soldOut;
        if (!line.name && !order.items) return booth.products?.some(item=>item.soldOut);
        if (!order.items?.length && !products.length) return false;
        return !matched[i] || matched[i].soldOut;
      });
      if (blocked) throw new HttpsError('failed-precondition','품절되거나 판매가 종료된 상품은 결제할 수 없습니다.');
      const available = () => lines.every((line,i) => {
        const current = priceLine(matched[i],line.choiceKey ? JSON.parse(line.choiceKey) : undefined);
        return current.name === line.name && current.price === line.price;
      });
      if (order.source === 'boothReservation') {
        if (!booth.visible || booth.breakActive || booth.breakUntil > Date.now() || payerSnap.get('withdrawalId')) throw new HttpsError('failed-precondition','지금은 예약을 확정할 수 없습니다.');
        const guard = db.doc('reservation/'+boothRef.id).collection('bookingLimits').doc(request.auth.uid);
        const limits = ctx.lookup(guard).data();
        waitRowId = createBookingTicket(tx, boothRef, booth, request.auth.uid, payerSnap.get('name'), lines).rowId;
        if (limits) tx.update(guard,{pending:limits.pending.filter(entry=>entry.id !== orderId)});
      } else {
        if (booth.onsiteQrEnabled === false) throw new HttpsError("failed-precondition","현장 QR 결제가 중지되었습니다.");
        if (booth.acceptIssuedQr === false && (booth.breakActive || booth.breakUntil > Date.now() || !available())) {
          throw new HttpsError("failed-precondition","휴식 또는 품절로 기존 QR 결제가 마감되었습니다.");
        }
        waitRowId = joinBooth(tx, boothRef, booth, request.auth.uid, payerSnap.get('name'), order.items || [],ctx).rowId;
      }
    }
    const reservation = waitRowId ? {reservationId:waitRowId,reservationNo:waitRowId} : {};
    // Free orders still get a receipt, but never touch either balance.
    if (!freeBoothOrder) {
      tx.update(payerSnap.ref, { balanceVersion:FieldValue.increment(1), balance: Number(payerSnap.data().balance || 0) - amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
      ctx.total+=amount;
      ctx.lastId=transactionRef.id;
    }
    if (order.issuerUid && order.fingerprint) {
      tx.update(db.doc('bank/checkout/onsiteStatus/'+orderId),{status:'paid',amount,receipt:waitRowId || transactionRef.id});
    }
    tx.update(orderRef, { ...(waitRowId ? {waitRowId,...reservation} : {}), status: "paid", payerUid: request.auth.uid, transactionId: transactionRef.id, paidAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { ...reservation, ...(freeBoothOrder ? {free:true} : {}), type:order.source === "councilOnsite" ? "reservation_payment" : "payment", payerUid: request.auth.uid, boothUid: order.shopUid, boothName: String(order.shopName || "상점").slice(0, 60), buyerStudentId: String(payerSnap.get("studentId") || ""), amount, memo: `${String(order.productName || "상품").slice(0, 80)} ${Number(order.quantity || 1)}개`.slice(0, 120), orderId, participantUids: [request.auth.uid, order.shopUid], createdAt: FieldValue.serverTimestamp() });
    return { ok: true, alreadyPaid: false, transactionId: transactionRef.id, ...reservation };
}

// Appreciation counts are independent of bingo, payments and drawing entries.
function appreciationStudent(snap, operator) {
  const user = snap.data();
  if (!user || user.status !== 'active' || user.withdrawalId || user.systemMerchant || user.isTeacher ||
      !/^\d{1,10}$/.test(user.studentId || '') ||
      !['member','booth_rep','admin1','support','council','deposit_checker'].includes(normalizeRole(user.role)) ||
      (operator.role === 'support' && normalizeRole(user.role) === 'admin1')) return null;
  const count = user.appreciationCount ?? 0;
  if (!Number.isSafeInteger(count) || count < 0) throw new HttpsError('failed-precondition','기존 수량을 확인해 주세요.');
  return {uid:user.uid || snap.id, name:user.name || '', studentId:String(user.studentId), count};
}

export const manageAppreciation = onCall({region:REGION,enforceAppCheck:true,consumeAppCheckToken:true}, async request => {
  rejectReplayedAppCheck(request);
  const roles = ['admin1'];
  const {action,term,uid,quantity,expected,studentId,name} = request.data || {};
  if (action==='donationFund') return db.runTransaction(async tx=>{
    await requireActiveRole(request,['admin1','support','council'],tx);
    return donationFundReport(tx,db);
  });
  if (['donationSettings','saveDonationSettings'].includes(action)) return db.runTransaction(async tx=>{
    await requireActiveRole(request,roles,tx);
    return donationSettings(tx,db,request.data,request.auth.uid);
  });
  if (action === 'search') {
    const operator = await requireActiveRole(request,roles);
    const text = typeof term === 'string' ? term.trim() : '';
    if (!text || text.length > 30) throw new HttpsError('invalid-argument','학번이나 이름을 입력하세요.');
    const matches = await db.collection('users').where(/^\d+$/.test(text) ? 'studentId' : 'name','==',text)
      .select('uid','name','studentId','status','withdrawalId','role','isTeacher','systemMerchant','appreciationCount').get();
    return {students:matches.docs.map(doc=>appreciationStudent(doc,operator)).filter(Boolean)
      .sort((a,b)=>a.studentId.localeCompare(b.studentId))};
  }
  if (action !== 'add' || typeof uid !== 'string' || !uid || uid.includes('/') || uid.length > 128 ||
      !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(expected) || expected < 0 ||
      !Number.isSafeInteger(expected + quantity)) throw new HttpsError('invalid-argument','대상과 추가 수량을 확인해 주세요.');
  return db.runTransaction(async tx => {
    const operator = await requireActiveRole(request,roles,tx);
    const snap = await readProfile(db,uid,tx);
    const student = appreciationStudent(snap,operator);
    if (!student || student.studentId !== studentId || student.name !== name || student.count !== expected)
      throw new HttpsError('failed-precondition','학생 정보 또는 수량이 변경되었습니다. 다시 검색해 주세요.');
    const count = expected + quantity;
    tx.update(snap.ref,{appreciationCount:count,appreciationUpdatedBy:request.auth.uid,
      appreciationUpdatedAt:FieldValue.serverTimestamp()});
    return {count};
  });
});

// One immutable debit per original credit. Retries with the same facts return the first receipt.
export const correctTopUp = onCall({region:REGION,enforceAppCheck:true,consumeAppCheckToken:true},async request=>{
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const {transactionId,uid,amount,reason}=request.data || {};
  if (typeof transactionId!=='string' || !/^[\w-]{1,160}$/.test(transactionId) ||
      typeof uid!=='string' || !uid || uid.includes('/') || !Number.isSafeInteger(amount) || amount<=0 ||
      typeof reason!=='string' || !reason.trim() || reason.trim().length>80) {
    throw new HttpsError("invalid-argument","원거래, 회수 포인트, 정정 사유를 확인하세요.");
  }
  const ledger=db.collection("bank/ledger/transactions");
  const correction=ledger.doc('correct-'+sha256(transactionId));
  const memo=reason.trim();
  return db.runTransaction(async tx=>{
    await requireActiveRole(request,["admin1"],tx);
    const [source,previous]=await tx.getAll(ledger.doc(transactionId),correction);
    if (!["topup","adjustment"].includes(source.get("type")) || source.get("uid")!==uid ||
        !Number.isSafeInteger(source.get("amount")) || source.get("amount")<amount) {
      throw new HttpsError("failed-precondition","해당 계정의 원래 충전 금액 안에서만 정정할 수 있습니다.");
    }
    if (previous.exists) {
      if (previous.get("type")==="topup_correction" && previous.get("originalTransactionId")===transactionId &&
          previous.get("uid")===uid && previous.get("amount")===amount && previous.get("memo")===memo &&
          previous.get("processedBy")===request.auth.uid) return {transactionId:correction.id,alreadyProcessed:true};
      throw new HttpsError("already-exists","이미 정정한 거래입니다. 거래 내역을 확인하세요.");
    }
    const profile=await readProfile(db,uid,tx), balance=profile.get("balance");
    if (!profile.exists || profile.get("systemMerchant") || profile.get("status")!=="active" || profile.get("withdrawalId")) {
      throw new HttpsError("failed-precondition","정정할 수 없는 계정입니다.");
    }
    if (!Number.isSafeInteger(balance) || balance<amount) throw new HttpsError("failed-precondition","회수할 포인트가 잔액을 초과합니다.");
    tx.create(correction,{type:"topup_correction",originalTransactionId:transactionId,uid,amount,memo,
      participantUids:[uid],processedBy:request.auth.uid,createdAt:FieldValue.serverTimestamp()});
    tx.update(profile.ref,{balanceVersion:FieldValue.increment(1), balance:balance-amount,lastTransactionId:correction.id,updatedAt:FieldValue.serverTimestamp()});
    return {transactionId:correction.id,alreadyProcessed:false};
  });
});

export const adjustUserBalance = onCall({ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async (request) => {
  rejectReplayedAppCheck(request);
  requireSignedIn(request);
  const uid = String(request.data?.uid || "").trim(), amount = positiveInteger(request.data?.amount, "충전 금액"), memo = String(request.data?.memo || "").trim().slice(0, 80);
  if (!uid || uid.includes("/") || uid.length>128) throw new HttpsError("invalid-argument", "충전 대상을 선택해 주세요.");
  const operationId = request.data?.operationId;
  if (typeof operationId !== "string" || !/^[a-f0-9-]{36}$/i.test(operationId)) throw new HttpsError("invalid-argument","충전 화면을 새로고침하세요.");
  const transactionRef = db.collection("bank/ledger/transactions").doc("adjust-"+sha256(request.auth.uid+"/"+operationId));
  return new Promise((resolve,reject)=>{
    const auth=request.auth;
    let group=creditGroups.get(auth.uid);
    if (!group || group.length>=16 || group.some(job=>job.uid===uid || job.transactionRef.id===transactionRef.id)) {
      group=[];
      creditGroups.set(auth.uid,group);
      setImmediate(()=>{
        if (creditGroups.get(auth.uid)===group) creditGroups.delete(auth.uid);
        void commitCredits(group);
      });
    }
    group.push({auth,uid,amount,memo,transactionRef,resolve,reject});
  });
});

// Coalesce only simultaneous submissions by one operator to distinct accounts.
// Each session and idempotency key is checked against the transaction snapshot.
const creditGroups=new Map();
async function commitCredits(group) {
  const actorUid=group[0].auth.uid;
  try {
    const values=await db.runTransaction(async tx=>{
      const ids=[...new Set([actorUid,...group.map(job=>job.uid)])];
      const [configSnap,...routes]=await tx.getAll(db.doc('info/site'),...ids.map(id=>routeRef(db,id)));
      const paths=ids.map((id,i)=>routes[i].get('profileId') || id);
      const refs=[...new Set(paths)].map(id=>db.collection('users').doc(id));
      const docs=await tx.getAll(...refs,...group.map(job=>job.transactionRef));
      const byId=new Map(docs.slice(0,refs.length).map(d=>[d.id,d]));
      const profiles=new Map(ids.map((id,i)=>[id,byId.get(paths[i])]));
      return group.map((job,i)=>applyCredit(tx,job,profiles.get(actorUid),profiles.get(job.uid),configSnap,docs[refs.length+i]));
    });
    group.forEach((job,i)=>job.resolve(values[i]));
  } catch(error) {
    // No writes commit on rejection. Isolate invalid requests from valid neighbors.
    if (group.length>1 && error instanceof HttpsError) {
      const mid=Math.floor(group.length/2);
      await Promise.all([commitCredits(group.slice(0,mid)),commitCredits(group.slice(mid))]);
    } else group.forEach(job=>job.reject(error));
  }
}

function applyCredit(tx,{auth,uid,amount,memo,transactionRef},actorSnap,targetSnap,configSnap,prior) {
    const actorUid=auth.uid;
    assertProfileOwner(actorSnap, actorUid);
    assertProfileOwner(targetSnap, uid);
    const targetRef = targetSnap.ref;
    const actor = actorSnap.data();
    if (actor?.status !== "active" || !creditOperatorRoles.includes(normalizeRole(actor.role))) {
      throw new HttpsError("permission-denied", "충전 권한이 없습니다.");
    }
    checkSession(actor,auth);
    if (prior.exists) {
      const saved = prior.data();
      if (saved.uid !== uid || saved.amount !== amount || saved.memo !== memo) throw new HttpsError("failed-precondition","이 요청은 다른 충전에 사용되었습니다.");
      return {ok:true, transactionId:transactionRef.id};
    }
    if (!targetSnap.exists || targetSnap.get("withdrawalId") || targetSnap.data().status !== "active") throw new HttpsError("not-found", "충전할 수 없는 계정입니다.");
    const config = configSnap.exists ? configSnap.data() : {};
    if (config.festivalEnded === true || config.systemOpen === false || config.topupEnabled === false) throw new HttpsError("failed-precondition", "현재 충전이 중지되었습니다.");
    const limit = 50000;
    if (amount > limit) throw new HttpsError("failed-precondition", "수동 충전은 한 번에 최대 " + limit.toLocaleString("ko-KR") + "원까지 가능합니다.");
    const targetRole = targetSnap.data().role;
    if (targetSnap.data().systemMerchant || !canCreditRole(actor.role, targetRole)) throw new HttpsError("permission-denied", "이 등급의 계정에는 충전할 수 없습니다.");
    tx.update(targetRef, { balanceVersion:FieldValue.increment(1), balance: Number(targetSnap.data().balance || 0) + amount, lastTransactionId: transactionRef.id, updatedAt: FieldValue.serverTimestamp() });
    tx.create(transactionRef, { type: "adjustment", uid, amount, memo, participantUids: [uid], processedBy: actorUid, createdAt: FieldValue.serverTimestamp() });
    return { ok: true, transactionId: transactionRef.id };
}

// Festival map data is separate from payment and legacy reservation records.
export const listFestivalBooths = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  requireSignedIn(request);
  if (request.auth.token?.email_verified !== true) throw new HttpsError("permission-denied", "이메일 인증이 필요합니다.");
  const member = (await readProfile(db, request.auth.uid)).data();
  if (!member || member.status !== "active" || member.withdrawalId || member.systemMerchant || normalizeRole(member.role) === "shop")
    throw new HttpsError("permission-denied", "가입을 완료한 회원만 이용할 수 있습니다.");
  checkSession(member, request.auth);
  const [snapshot, config] = await Promise.all([db.collection('info/booths/items').limit(300).get(), db.doc('info/site').get()]);
  const festivalName = String(config.data()?.festivalName || '').trim() || '복성페이';
  return { festivalName, categories: festivalCategories, booths: snapshot.docs.filter(doc => doc.data().visible === true).map(doc => {
    const b = doc.data();
    return { id: doc.id, shortcutUrl: b.shortcutUrl || "", category: publicBoothCategory(b.category), roomId: b.roomId, floor: b.floor, name: b.name, description: b.description, products: b.products, breakActive: b.breakActive === true || b.breakUntil > Date.now() };
  }) };
});
const boothVersion = doc => doc.updateTime.seconds + ':' + doc.updateTime.nanoseconds;
export const listManagedFestivalBooths = operationalCall('listManagedFestivalBooths',{ region: REGION, enforceAppCheck: true }, async request => {
  const profile = await requireActiveRole(request, boothManagementRoles);
  const admin = profile.role === 'admin1';
  const booths = db.collection('info/booths/items'), scoped = councilStaffRoles.includes(profile.role);
  const query = admin ? booths : scoped ? booths.where(FieldPath.documentId(),'in',[...councilCatalogBooths,'council-donate']) : booths.where('managerUids', 'array-contains', request.auth.uid);
  const snapshot = await query.limit(300).get();
  if (!admin && !scoped && (!profile.boothSession || profile.boothSession.authTime !== request.auth.token.auth_time)) throw new HttpsError('permission-denied', '부스 담당자 모드가 필요합니다.');
  const visible = snapshot.docs.filter(doc => (!doc.get('archived') || (admin && request.data?.includeArchived === true)) &&
    (admin || scoped || (doc.id !== 'council-donate' && doc.id === profile.boothSession.boothId)));
  return { admin, categories: festivalCategories, booths: visible.map(doc => ({ id: doc.id, ...doc.data(), ...(admin ? {deleteVersion:boothVersion(doc)} : {}), donationQrEligible:donationOperatorRoles.includes(profile.role) && doc.id==='council-donate', products:catalogProducts(doc.get('products')), category:publicBoothCategory(doc.get('category')), updatedAt: undefined })) };
});
export const setFestivalBoothManager = operationalCall('setFestivalBoothManager',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  await requireActiveRole(request, ['admin1']);
  const requestedId = String(request.data?.boothId || '').trim();
  const bulk = request.data?.uids !== undefined;
  const uids = bulk ? request.data.uids : [String(request.data?.uid || '').trim()];
  if (!Array.isArray(uids) || !uids.length || uids.length > 20 ||
      uids.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 128 || id.includes('/')) ||
      new Set(uids).size !== uids.length ||
      (bulk && (!requestedId || request.data.location || request.data.createClassBooth))) {
    throw new HttpsError('invalid-argument','기존 부스와 담당자 1~20명을 확인하세요.');
  }
  const assigned = request.data?.assigned;
  const place = request.data?.location;
  if ((requestedId && !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(requestedId)) ||
      (!requestedId && !(place && assigned === true)) || typeof assigned !== 'boolean') {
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
    await requireActiveRole(request, ['admin1'], tx);

    let boothRef;
    if (newRoom) {
      if (isSharedBoothRoom(newRoom)) throw new HttpsError('failed-precondition','체육관 부스를 먼저 등록한 뒤 담당할 부스를 선택하세요.');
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
    if (assigned && boothId === 'council-donate') throw new HttpsError('permission-denied','기부 부스는 관리자·축준위·학생회가 운영합니다. 별도 담당자를 지정할 수 없습니다.');
    const users = await readProfiles(db, uids, tx, boothRef);
    const booth = users.pop();
    if (booth.get('archived')) throw new HttpsError('failed-precondition','운영 종료된 부스는 담당자를 지정할 수 없습니다.');
    if (!booth.exists && !newRoom) throw new HttpsError('not-found', '부스를 찾을 수 없습니다.');
    const before = Array.isArray(booth.data()?.managerUids) ? booth.data().managerUids : [];
    if (bulk && uids.some(uid => before.includes(uid) === assigned))
      throw new HttpsError('failed-precondition','담당자 명단이 변경됐습니다. 다시 불러온 후 확인하세요.');
    const after = assigned ? [...new Set([...before,...uids])] : before.filter(id => !uids.includes(id));
    if (after.length > 20) throw new HttpsError('failed-precondition', '부스 담당자는 최대 20명입니다.');
    users.forEach((user,i) => {
      const uid = uids[i];
      if (assigned && (!user.exists || user.get('withdrawalId') || user.get('status') !== 'active' ||
          user.get('systemMerchant') || normalizeRole(user.get('role')) !== 'booth_rep'))
        throw new HttpsError('failed-precondition','활성 상태의 부스 대표 계정만 부스 담당자로 지정할 수 있습니다.');
      if (!user.exists) return;
      const clear = {};
      if (!assigned && user.get('boothSession.boothId') === boothId) clear.boothSession=FieldValue.delete();
      if (!assigned && user.get('boothChallenge.boothId') === boothId) clear.boothChallenge=FieldValue.delete();
      if (before.includes(uid) !== assigned || Object.keys(clear).length)
        tx.update(user.ref,{...clear,updatedAt:FieldValue.serverTimestamp()});
    });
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
async function removeFestivalBooth(request, id) {
  const archive = request.data.action === 'archive';
  if (!id || /^council(?:-|$)/.test(id)) throw new HttpsError('failed-precondition','학생회 고정 부스는 삭제할 수 없습니다.');
  return db.runTransaction(async tx => {
    await requireActiveRole(request,['admin1'],tx);
    const ref = db.collection('info/booths/items').doc(id);
    const doc = await tx.get(ref);
    if (!doc.exists) throw new HttpsError('not-found','부스를 찾을 수 없습니다.');
    if (doc.get('archived')) throw new HttpsError('failed-precondition','이미 운영이 종료된 부스입니다.');
    if (request.data.version !== boothVersion(doc)) throw new HttpsError('failed-precondition','부스 정보가 변경되었습니다. 최신 정보를 확인하고 다시 시도하세요.',{reason:'booth_changed'});
    const booth = doc.data();
    let merchant;
    if (!archive) {
      if (booth.lastNumber || booth.legacyMerchantUids?.length) {
        throw new HttpsError('failed-precondition','발급한 티켓 또는 기존 정산 연결이 있는 부스는 삭제할 수 없습니다.');
      }
      const ledger = db.collection('bank/ledger/transactions');
      const [tickets, sales, orders] = await Promise.all([
        tx.get(db.doc('reservation/'+id).collection('tickets').limit(1)),
        tx.get(ledger.where('festivalBoothId','==',id).limit(1)),
        tx.get(db.collection('bank/checkout/orders').where('festivalBoothId','==',id).select('status','expiresAt','transactionId'))
      ]);
      if (!tickets.empty || !sales.empty ||
          orders.docs.some(o => o.get('transactionId') || !['pending','expired','cancelled'].includes(o.get('status')))) {
        throw new HttpsError('failed-precondition','거래·예약 이력 또는 기존 정산 연결이 있는 부스는 삭제할 수 없습니다.');
      }
      if (orders.docs.some(o => o.get('status') === 'pending' && !(o.get('expiresAt')?.toMillis() <= Date.now()))) {
        throw new HttpsError('failed-precondition','결제 대기 중인 예약 또는 QR이 있습니다. 만료 후 다시 시도하세요.');
      }
      merchant = booth.merchantUid && await readProfile(db,booth.merchantUid,tx);
      if (merchant && (!merchant.exists || merchant.get('systemMerchant') !== true || merchant.get('role') !== 'settlement' ||
          merchant.get('settlementBoothId') !== id || merchant.get('balance') !== 0 ||
          !(await tx.get(ledger.where('boothUid','==',booth.merchantUid).limit(1))).empty)) {
        throw new HttpsError('failed-precondition','정산 계정 또는 거래 내역을 확인하세요.');
      }
    }
    const managers = await readProfiles(db, booth.managerUids || [], tx);
    for (const manager of managers) {
      if (!manager.exists) continue;
      const changes = {updatedAt:FieldValue.serverTimestamp()};
      for (const field of ['boothSession','boothChallenge']) {
        if (manager.get(field+'.boothId') === id) changes[field] = FieldValue.delete();
      }
      if (manager.get('workBooth') === id) changes.workBooth = FieldValue.delete();
      tx.update(manager.ref,changes);
    }
    if (archive) {
      // Keep the booth ID and settlement references for existing tickets and refunds.
      tx.update(ref,{archived:true, archivedAt:FieldValue.serverTimestamp(), updatedBy:request.auth.uid,
        updatedAt:FieldValue.serverTimestamp(), visible:false, onsiteQrEnabled:false, managerUids:[]});
      return {ok:true,boothId:id,archived:true};
    }
    if (merchant) {
      tx.delete(merchant.ref);
      tx.delete(routeRef(db,booth.merchantUid));
    }
    tx.delete(ref);
    return {ok:true,boothId:id};
  });
}

export const saveFestivalBooth = operationalCall('saveFestivalBooth',{ region: REGION, enforceAppCheck: true, consumeAppCheckToken: true }, async request => {
  rejectReplayedAppCheck(request);
  const profile = await requireActiveRole(request, boothManagementRoles);
  const admin = profile.role === 'admin1';
  const input = request.data || {}, requestedId = String(input.id || '').trim();
  if (input.action === 'delete' || input.action === 'archive') {
    if (!admin) throw new HttpsError('permission-denied','관리자만 부스를 삭제할 수 있습니다.');
    if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(requestedId)) throw new HttpsError('invalid-argument','부스 ID를 확인하세요.');
    return removeFestivalBooth(request,requestedId);
  }
  const scoped = councilStaffRoles.includes(profile.role);
  if (scoped && !councilCatalogBooths.includes(requestedId)) throw new HttpsError('permission-denied','학생회 사진·키링 부스만 설정할 수 있습니다.');
  if (requestedId==='council-donate') throw new HttpsError('failed-precondition','전용 기부 부스는 일반 부스로 변경할 수 없습니다.');
  if ((requestedId && !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(requestedId)) || (!requestedId && !admin)) throw new HttpsError('invalid-argument', '올바른 부스 ID를 입력하세요.');
  const name = String(input.name || '').trim(), description = String(input.description || '').trim();
  if (!name || name.length > 60 || description.length > 500 || !Array.isArray(input.products) || input.products.length > 30) throw new HttpsError('invalid-argument', '부스 정보나 상품 개수를 확인하세요.');
  // Older clients omit category when editing another field.
  const category = input.category;
  if (category !== undefined && category !== '' && !festivalCategories.includes(category)) {
    throw new HttpsError('invalid-argument', '목록에서 부스 카테고리를 선택하세요.');
  }
  let shortcutUrl;
  if (input.shortcutUrl !== undefined) {
    if (typeof input.shortcutUrl !== 'string' || input.shortcutUrl.length > 2048) {
      throw new HttpsError('invalid-argument', '부스 살펴보기 URL을 확인하세요.');
    }
    shortcutUrl = input.shortcutUrl.trim();
    if (shortcutUrl) shortcutUrl = safeHttpsUrl(shortcutUrl, '부스 살펴보기');
  }
  const products = input.products.map(item => {
    const productName = String(item?.name || '').trim(), price = Number(item?.price), productDescription = String(item?.description || '').trim();
    if (!productName || productName.length > 60 || !Number.isSafeInteger(price) || price < 0 || price > 1000000 || productDescription.length > 200) throw new HttpsError('invalid-argument', '상품 이름과 가격을 확인하세요.');
    const optionGroups = normalizeOptionGroups(item?.optionGroups);
    return { productId:item.productId, name: productName, price, description: productDescription, ...(optionGroups.length ? {optionGroups} : {}) };
  });
  const booths = db.collection('info/booths/items');
  const roomId = String(input.roomId || '').trim(), floor = Number(input.floor);
  const location = {roomId,floor};
  const sharedRoom = isSharedBoothRoom(location);
  const createInGym = !requestedId && sharedRoom;
  if (createInGym && (typeof input.creationKey !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.creationKey)))
    throw new HttpsError('invalid-argument','체육관 부스 등록 화면을 다시 열어 주세요.');
  return db.runTransaction(async tx => {
    let id = requestedId;
    let allocation, current;
    if (createInGym) {
      const key = sha256(request.auth.uid+'/'+input.creationKey);
      const registry = db.doc('info/booths/counters/gym');
      const [counter, legacy] = await tx.getAll(registry, booths.doc('gym-'+key.slice(0,16)));
      id = counter.get('requests')?.[key] || (legacy.exists ? legacy.id : '');
      if (!id) {
        // Reserve the number and the retry key in the same commit as the booth.
        let number = counter.get('last') ?? 0;
        do {
          if (++number > 99) throw new HttpsError('resource-exhausted','체육관 부스 번호 01~99가 모두 사용되었습니다.');
          id = 'booth-3200-gym-'+String(number).padStart(2,'0');
          current = await tx.get(booths.doc(id));
        } while (current.exists);
        allocation = {registry, number, key};
      }
    } else if (!id) {
      id = boothProfileId(location);
    }
    const ref = booths.doc(id);
    current ??= await tx.get(ref);
    const old = current.data();
    if (old?.archived) throw new HttpsError('failed-precondition','운영 종료된 부스의 ID는 기록 보존을 위해 재사용할 수 없습니다.');
    if (scoped) {
      await requireActiveRole(request,councilStaffRoles,tx);
      if (!current.exists) throw new HttpsError('not-found','부스를 찾을 수 없습니다.');
      if (input.bingoSpot !== undefined) throw new HttpsError('permission-denied','빙고 지정은 관리자 전용입니다.');
    } else if (admin) await requireActiveRole(request, ['admin1'], tx);
    else {
      const actor = (await readProfile(db, request.auth.uid, tx)).data();
      if (actor?.status !== 'active' || normalizeRole(actor.role) !== 'booth_rep' || actor.boothSession?.boothId !== id || actor.boothSession.authTime !== request.auth.token.auth_time) throw new HttpsError('permission-denied', '담당 부스 모드가 필요합니다.');
    }
    if (!admin && !scoped && (!current.exists || !Array.isArray(old.managerUids) || !old.managerUids.includes(request.auth.uid))) throw new HttpsError('permission-denied', '배정된 부스만 수정할 수 있습니다.');
    if (!admin && !scoped && councilCatalogBooths.includes(id) && !old.products?.length && products.length)
      throw new HttpsError('permission-denied','첫 예약 상품과 가격은 관리자·축준위·학생회가 등록해야 합니다.');
    if (createInGym && !allocation) {
      if (!old) throw new HttpsError('not-found','이전에 등록한 부스가 삭제되었습니다. 등록 화면을 다시 열어 주세요.');
      return {ok:true, boothId:id, productIds:(old.products || []).map(p => p.productId)};
    }
    if (!old && requestedId && !sharedRoom && requestedId === boothProfileId(location)) {
      throw new HttpsError('not-found','삭제된 부스입니다. 새로 등록해 주세요.');
    }
    if (!old && requestedId) {
      throw new HttpsError('invalid-argument','부스 ID는 선택한 장소에서 자동으로 정해집니다.');
    }
    if (old && !requestedId) throw new HttpsError('already-exists','이 장소에 이미 부스가 있습니다. 기존 부스를 수정하세요.');
    let settings = {};
    const clearSpot = [];
    if (admin || scoped) {
      const unplaced=['council-photo','council-keyring'].includes(id) && !floor && !roomId;
      if (!unplaced && (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(roomId) || !Number.isInteger(floor) || floor < 1 || floor > 5)) throw new HttpsError('invalid-argument', '위치 또는 담당자 정보를 확인하세요.');
      settings = { ...location, visible: input.visible === true };
      // 빙고 지정 칸(기부·포토부스·부적 키링)마다 부스는 하나뿐이다. 새로 지정하면 다른 부스의 지정은 푼다.
      // 예전 기부 부스 지정(bingoDonation)은 새 값으로 바꾼다.
      if (input.bingoSpot !== undefined) {
        const spot = String(input.bingoSpot || '');
        if (spot && !BINGO_SPOT_KEYS.includes(spot)) throw new HttpsError('invalid-argument', '빙고 칸을 목록에서 고르세요.');
        settings.bingoSpot = spot;
        settings.bingoDonation = false;
        clearSpot.push(...await bingoSpotConflicts(tx, booths, spot, id));
      }
      if (!unplaced && (roomId !== old?.roomId || floor !== old?.floor)) {
        const locationId = sharedRoom ? null : boothProfileId(location);
        if (old && /^booth-\d{3,4}$/.test(id) && id !== locationId) {
          throw new HttpsError('failed-precondition','장소로 발급된 부스 ID는 이동할 수 없습니다.');
        }
        if (!sharedRoom) {
          const existing = await tx.get(booths.where('floor','==',floor).where('roomId','==',roomId));
          if (existing.docs.some(booth=>booth.id !== id)) throw new HttpsError('already-exists','이 장소에 이미 부스가 있습니다.');
        }
        if (old?.merchantUid) await assignSettlement(tx, db, ref, {...old,...location});
      }
    }
    if (input.acceptIssuedQr !== undefined) {
      if (typeof input.acceptIssuedQr !== 'boolean') throw new HttpsError('invalid-argument','기존 QR 접수 여부를 선택하세요.');
      settings.acceptIssuedQr = input.acceptIssuedQr;
    }
    if (shortcutUrl !== undefined) settings.shortcutUrl = shortcutUrl;
    // Drop the retired field when saving a legacy booth, even from a cached client.
    if (old && Object.hasOwn(old, 'batchSize')) settings.batchSize = FieldValue.delete();
    if (category !== undefined) {
      const selected = publicBoothCategory(category);
      // Keep historical categories for existing bingo cards until the booth changes category.
      settings.category = old?.category && publicBoothCategory(old.category) === selected ? old.category : selected;
    }
    const storedProducts = saveProducts(old?.products,products);
    if (allocation) {
      tx.set(allocation.registry, {last:allocation.number, requests:{[allocation.key]:id}}, {merge:true});
    }
    clearSpot.forEach(other => tx.update(other, { bingoSpot: '', bingoDonation: false }));
    tx.set(ref, { ...settings, updatedBy:request.auth.uid, operatorChangedAt:FieldValue.serverTimestamp(), name, description, products: storedProducts, breakActive: input.breakActive === true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return {ok:true, boothId:id, productIds:storedProducts.map(item=>item.productId)};
  });
});
export { archiveFinishedTickets } from './ticket-archive.js';
export { festivalDesk } from './festival-desk.js';

export { waitAlertSettings, classWaitChanged, councilWaitChanged, waitPreferencesChanged, sendWaitPush, notifyRefundDeclined, notifyBoothRefund, notifyBoothDeparture } from './wait-alerts.js';

export {festivalBanners,notifyBannerReview} from './banners.js';
export {auditBankWrites} from './activity-audit.js';

// A separate trigger keeps push delivery out of payment and login response times.
export const notifyBankIncident=onValueCreated({
  ref:'/audit/errors/entries/{ticket}',region:'asia-southeast1',instance:'hs-bokseong-default-rtdb'
},async e=>{
  const {ticket}=e.params;
  await notifyIncident(rtdb,ticket,e.data.val(),async notice=>{
    const result=await alertAdministrators(db,'incident-'+ticket,[],false,notice);
    if(result.failed)logger.warn('incident_push_incomplete');
  });
});

export const listActivityLogs = operationalCall('listActivityLogs',{region:REGION,enforceAppCheck:true},async request=>{
  const admin=await requireActiveRole(request,['admin1']);
  if(request.data?.incident){
    const result=await manageIncidents(rtdb,request.auth.uid,request.data.incident);
    await recordAuditRead(request.auth.uid,'errors',admin.name);
    return result;
  }
  if(request.data?.exportPage===true) return exportRecords(db,rtdb,request,admin.name);
  const category=request.data?.category;
  if (!['operations','transactions','reservations','access'].includes(category)) throw new HttpsError('invalid-argument','로그 종류를 선택하세요.');
  const result=await rtdb.ref('audit/'+category+'/entries').orderByKey().limitToLast(50).get();
  await recordAuditRead(request.auth.uid,category,admin.name);
  const rows=[];
  result.forEach(child=>{rows.push({id:child.key,...child.val()});});
  return {rows:rows.reverse()};
});

async function recordAuditRead(uid,collection,actorName) {
  const at=Date.now();
  await rtdb.ref('audit/operations/entries/'+at+'-'+crypto.randomUUID()).set(await withAuditDetails(db,{at,action:'audit_read',actorUid:uid,actorName,collection}));
}

// ── 학생회를 찾아라 빙고 ─────────────────────────────────────────────
// 빙고판: bingo/state/boards/{uid} (본인만 읽기). 임원 상태: bingo/state/officers/{uid} (서버만).
// 부스 칸은 결제 기록, 학생회 먹거리 부스 칸은 예약 수령 기록으로 자동 체크하고, 학생회 칸만 임원 QR로 찍는다.
const bingoBoardRef = (uid) => db.doc(`bingo/state/boards/${uid}`);
const bingoOfficerRef = (uid) => db.doc(`bingo/state/officers/${uid}`);
const BINGO_PAYMENT_TYPES = ["payment", "external_payment"];
const BINGO_REVERSAL_TYPES = ["refund", "cancellation"];

async function requireBingoOpen() {
  const config = (await db.doc("info/site").get()).data() || {};
  if (config.bingoEnabled === false) throw new HttpsError("failed-precondition", "지금은 빙고 이벤트를 하지 않아요.");
}

function bingoView(board) {
  const done = board.done || {};
  return {
    cells: board.cells.map((cell) => ({ ...refreshCell(cell), done: !!done[cell.id] })),
    ...boardSummary(board.cells, done),
    next: nearestLine(board.cells.map(refreshCell), done),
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
async function createBingoBoard(uid, profile, previous) {
  const booths = await bingoBoothsByMerchant();
  const cells = createBoardCells([...booths.values()]);
  const [payments, tickets, archives] = await Promise.all([
    db.collection("bank/ledger/transactions").where("payerUid", "==", uid).limit(300).get(),
    db.collection("reservation/council/tickets").where("customerUid", "==", uid).limit(50).get(),
    db.doc(`bingo/state/pickups/${uid}`).get(),
  ]);
  let done = {};
  // 환불·취소된 결제와 0원 영수증은 칸을 채우지 않는다(matchingBoothCells).
  const reversed = new Set(payments.docs.filter((doc) => BINGO_REVERSAL_TYPES.includes(doc.get("type")) && doc.get("originalTransactionId")).map((doc) => doc.get("originalTransactionId")));
  for (const doc of payments.docs) {
    const tx = doc.data();
    if (!BINGO_PAYMENT_TYPES.includes(tx.type) || tx.cancelled === true || tx.status === "cancelled" || reversed.has(doc.id)) continue;
    const ids = matchingBoothCells(cells, done, booths.get(tx.boothUid), tx.amount).map((cell) => cell.id);
    done = applyBingoMarks({ cells, done }, ids, `transaction:${doc.id}`).done;
  }
  if (archives.exists || tickets.docs.some((doc) => doc.get("currentStatus") === "picked_up")) {
    done = applyBingoMarks({ cells, done }, ["council-booth"], "reservation").done;
  }
  // 옛 구성 판을 새로 만들 때, 이미 만난 임원 칸은 그대로 옮긴다.
  for (const old of previous?.cells || []) {
    const mark = previous.done?.[old.id];
    const cell = old.character && cells.find((item) => item.character === old.character);
    if (mark && cell && String(mark.source || "").startsWith("officer:") && !done[cell.id]) done = { ...done, [cell.id]: mark };
  }
  return {
    uid, version: BINGO_BOARD_VERSION, name: String(profile.name || "").slice(0, 40), studentId: String(profile.studentId || "").slice(0, 20),
    cells, done, ...boardSummary(cells, done), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
}

const currentBingoBoard = (snap) => snap.exists && snap.get("version") === BINGO_BOARD_VERSION;

// 판이 없거나 옛 구성이면 새 구성으로 만든다. 지난 결제·수령은 다시 반영한다.
async function ensureBingoBoard(uid, profile) {
  const ref = bingoBoardRef(uid);
  const existing = await ref.get();
  if (currentBingoBoard(existing)) return existing.data();
  const created = await createBingoBoard(uid, profile, existing.data());
  return db.runTransaction(async (tx) => {
    const again = await tx.get(ref);
    if (currentBingoBoard(again)) return again.data();
    tx.set(ref, created);
    return created;
  });
}

export const getBingoBoard = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  const profile = await requireActiveRole(request, paymentRoles);
  await requireBingoOpen();
  return { board: bingoView(await ensureBingoBoard(request.auth.uid, profile)) };
});

// 판이 있는 학생만 갱신한다. 판이 없으면 처음 열 때 기록을 모아 반영한다.
async function markBingoCells(uid, pickCells, source, skip) {
  const ref = bingoBoardRef(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    if (skip && await skip(tx)) return;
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
  if (!tx || !tx.payerUid) return;
  // 환불·취소되면 그 결제로 채운 칸을 다시 비운다.
  if (BINGO_REVERSAL_TYPES.includes(tx.type) && tx.originalTransactionId) {
    await unmarkBingoCells(tx.payerUid, `transaction:${tx.originalTransactionId}`);
    return;
  }
  if (!BINGO_PAYMENT_TYPES.includes(tx.type) || !tx.boothUid || !Number.isSafeInteger(tx.amount) || tx.amount < 0) return;
  const booth = await db.collection("info/booths/items").where("merchantUid", "==", tx.boothUid).limit(1).get();
  if (booth.empty) return;
  const source = `transaction:${event.params.transactionId}`;
  await markBingoCells(tx.payerUid, (board) => matchingBoothCells(board.cells, board.done, booth.docs[0].data(), tx.amount), source,
    // 환불이 먼저 처리된 뒤 이 알림이 늦게 오면 칸을 채우지 않는다.
    async (t) => (await t.get(db.collection("bank/ledger/transactions").where("originalTransactionId", "==", event.params.transactionId).limit(5))).docs.some((doc) => BINGO_REVERSAL_TYPES.includes(doc.get("type"))));
});

async function unmarkBingoCells(uid, source) {
  const ref = bingoBoardRef(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const board = snap.data();
    const done = { ...(board.done || {}) };
    const cleared = Object.keys(done).filter((id) => done[id]?.source === source);
    if (!cleared.length) return;
    cleared.forEach((id) => { delete done[id]; });
    tx.update(ref, { done, ...boardSummary(board.cells, done), updatedAt: FieldValue.serverTimestamp() });
  });
}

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
  await requireActiveRole(request, bingoOperatorRoles);
  const snap = await bingoOfficerRef(request.auth.uid).get();
  return bingoOfficerState(request.auth.uid, snap.data());
});

async function bingoSpotConflicts(tx, booths, spot, id) {
  if (!spot) return [];
  const [same, legacy] = await Promise.all([
    tx.get(booths.where('bingoSpot','==',spot)),
    spot === 'donation' ? tx.get(booths.where('bingoDonation','==',true)) : null,
  ]);
  return [...new Map([...same.docs,...(legacy?.docs || [])].filter(doc=>doc.id!==id).map(doc=>[doc.id,doc.ref])).values()];
}

export const setBingoOfficer = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  const profile = await requireActiveRole(request, bingoOperatorRoles);
  const booths = db.collection('info/booths/items');
  if (request.data?.action === 'listSpots') {
    const rows = await booths.select('name','bingoSpot','bingoDonation','archived').get();
    return {booths:rows.docs.filter(doc=>!doc.get('archived')).map(doc=>({id:doc.id,name:doc.get('name') || doc.id,spot:doc.get('bingoSpot') || (doc.get('bingoDonation') ? 'donation' : '')}))};
  }
  if (request.data?.action === 'assignSpot') {
    const {id,spot} = request.data;
    if (typeof id!=='string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id) || (spot!=='' && !BINGO_SPOT_KEYS.includes(spot)))
      throw new HttpsError('invalid-argument','부스와 빙고 칸을 확인하세요.');
    await db.runTransaction(async tx=>{
      await requireActiveRole(request,bingoOperatorRoles,tx);
      const booth=await tx.get(booths.doc(id));
      if (!booth.exists || booth.get('archived')) throw new HttpsError('not-found','부스가 없습니다.');
      for (const ref of await bingoSpotConflicts(tx,booths,spot,id)) tx.update(ref,{bingoSpot:'',bingoDonation:false});
      tx.update(booth.ref,{bingoSpot:spot,bingoDonation:false,updatedBy:request.auth.uid,updatedAt:FieldValue.serverTimestamp()});
    });
    return {ok:true};
  }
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
  const issuer = await readProfile(db, parsed.uid);
  if (!bingoOperatorRoles.includes(normalizeRole(issuer.get('role'))) || issuer.get('status') !== 'active' || issuer.get('withdrawalId'))
    throw new HttpsError("failed-precondition", "운영 권한이 있는 임원의 QR을 확인하세요.");
  if (!officer?.active) throw new HttpsError("failed-precondition", "지금은 쉬는 중인 임원이에요.");
  if (!verifyBingoToken(officer.seed, parsed)) throw new HttpsError("deadline-exceeded", "QR이 만료되었어요. 임원에게 새 QR을 보여 달라고 해 주세요.");
  const character = BINGO_CHARACTERS[officer.character];
  if (!character) throw new HttpsError("failed-precondition", "임원 캐릭터를 확인할 수 없어요.");
  // 판이 아직 없거나 옛 구성이면 먼저 만든다.
  const ref = bingoBoardRef(request.auth.uid);
  if (!currentBingoBoard(await ref.get())) await ensureBingoBoard(request.auth.uid, (await readProfile(db, request.auth.uid)).data() || {});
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

// 추첨용 응모 명단(관리자).
export const listBingoEntrants = onCall({ region: REGION, enforceAppCheck: true }, async (request) => {
  await requireActiveRole(request, bingoOperatorRoles);
  const snapshot = await db.collection("bingo/state/boards").where("tickets", ">", 0).limit(2000).get();
  // 옛 구성 판은 다시 열어 새 판이 만들어져야 명단에 들어간다.
  const rows = snapshot.docs.filter(currentBingoBoard).map((doc) => {
    const board = doc.data();
    return { uid: doc.id, name: board.name || "", studentId: board.studentId || "", lines: board.lines || 0, tickets: ticketsFor(board.lines || 0, board.complete === true), complete: board.complete === true };
  }).sort((a, b) => b.tickets - a.tickets || String(a.studentId).localeCompare(String(b.studentId)));
  return { rows, totalTickets: rows.reduce((sum, row) => sum + row.tickets, 0), completeCount: rows.filter((row) => row.complete).length };
});

export { sendAccountEmail } from './account-mail.js';

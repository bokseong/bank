import { auth as bankAuth } from './firebase-staff.js?v=20261117-1';
await bankAuth.authStateReady();
import { app, functions, ensureAppCheck, webPushCertificateKey } from './firebase.js?v=20261117-1';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { qs, show, escapeHtml, operationId, friendlyError, showToast, setBusy } from './shared.js';

const STORAGE_KEY = 'bokseong-reservation-sessions-v2:' + bankAuth.currentUser?.uid;
const LEGACY_STORAGE_KEY = 'bokseong-reservation-session-v1:' + bankAuth.currentUser?.uid;
const DEVICE_KEY_STORAGE = 'bokseong-reservation-device-key-v1';
const lookupReservation = httpsCallable(functions, 'lookupReservation');
const getCustomerReservation = httpsCallable(functions, 'getCustomerReservation');
const cancelReservation = httpsCallable(functions, 'cancelOwnReservation');
const getPublicSettings = httpsCallable(functions, 'getPublicSettings');
const registerNotificationDevice = httpsCallable(functions, 'registerNotificationDevice');
const startReservationPayment = httpsCallable(functions, 'startReservationPayment');

let sessions = readSessions();
let session = sessions.find((item) => item?.token) || sessions[0] || null;
let settings = null;
let recoveredTimer = null;
let messaging = null;
let foregroundMessageListener = false;
let recoveredReservations = [];
let noShowTimer = null;

function deviceKey() {
  let value = localStorage.getItem(DEVICE_KEY_STORAGE);
  if (!/^[0-9a-f]{64}$/i.test(value || '')) {
    value = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(DEVICE_KEY_STORAGE, value);
  }
  return value;
}

function readSessions() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(value)) return value.filter((item) => item?.reservationId);
  } catch { /* Fall through to legacy storage. */ }
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY));
    return legacy?.reservationId ? [legacy] : [];
  } catch { return []; }
}

function saveSession(value) {
  if (value) {
    sessions = [value, ...sessions.filter((item) => item?.reservationId !== value.reservationId)].slice(0, 10);
    session = value;
  } else if (session?.reservationId) {
    sessions = sessions.filter((item) => item?.reservationId !== session.reservationId);
    session = sessions.find((item) => item?.token) || sessions[0] || null;
  }
  if (sessions.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
  else localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(LEGACY_STORAGE_KEY);
}

function selectSession(reservationId) {
  const next = sessions.find((item) => item?.reservationId === reservationId)
    || recoveredReservations.find((item) => item.id === reservationId);
  if (!next) return;
  session = next.token ? next : { reservationId: next.id, studentId: next.studentId, studentName: next.studentName, recovered: true };
  if (session.token) startTokenPolling();
  else startRecoveredPolling();
}

function renderSavedReservations() {
  const element = qs('#saved-reservations');
  const items = [...sessions.filter((item) => item?.token), ...recoveredReservations.map((item) => ({ ...item, reservationId: item.id, recovered: true }))];
  const unique = items.filter((item, index) => items.findIndex((other) => (other.reservationId || other.id) === (item.reservationId || item.id)) === index);
  element.innerHTML = unique.map((item) => {
    const id = item.reservationId || item.id;
    const active = id === session?.reservationId;
    return `<button type="button" class="button button--secondary" data-saved-reservation="${escapeHtml(id)}" ${active ? 'disabled' : ''}>${escapeHtml(item.reservationNo || '저장된 예약')}${item.menuName ? ` · ${escapeHtml(item.menuName)}` : ''}</button>`;
  }).join('');
  show(element, unique.length > 1);
}

async function initialize() {
  try {
    await ensureAppCheck();
    const member = bankAuth.currentUser && (await httpsCallable(functions,'getMemberSession')()).data.profile;
    if (!member?.canReserve) {
      showLanding();
      show(qs('.landing-actions'), false);
      qs('#landing-view .section-heading p').textContent = member ? '현재 계정 또는 모드에서는 개인 예약을 이용할 수 없습니다.' : '은행에 로그인한 뒤 예약을 이용하세요.';
      return;
    }
    await loadSettings();
    if (session?.reservationId && session?.token) startTokenPolling();
    else if (session?.studentId && session?.studentName) startRecoveredPolling();
    else showLanding();
  } catch (error) {
    showLanding();
    showToast(friendlyError(error), 6000);
  } finally {
    show(qs('#loading-view'), false);
  }
  if (session?.reservationId && session?.token && 'Notification' in window && Notification.permission === 'granted') registerPushDevice().catch(() => {});
}

async function registerPushDevice(requestPermission = false) {
  if (!session?.reservationId || !session?.token) throw new Error('최초 예약 기기에서만 알림을 연결할 수 있습니다.');
  if (!('Notification' in window) || !('serviceWorker' in navigator)) throw new Error('이 브라우저는 푸시 알림을 지원하지 않습니다.');
  const messagingSdk = await import('https://www.gstatic.com/firebasejs/13.2.0/firebase-messaging.js');
  if (!(await messagingSdk.isSupported())) throw new Error('이 브라우저는 푸시 알림을 지원하지 않습니다.');
  let permission = Notification.permission;
  if (permission !== 'granted' && requestPermission) permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('브라우저 알림 권한이 필요합니다.');

  if (!webPushCertificateKey) throw new Error('알림 설정이 아직 준비되지 않았습니다.');
  const registration = await navigator.serviceWorker.register('./firebase-messaging-sw.js', { scope: './' });
  messaging ||= messagingSdk.getMessaging(app);
  const fcmToken = await messagingSdk.getToken(messaging, { vapidKey: webPushCertificateKey, serviceWorkerRegistration: registration });
  if (!fcmToken) throw new Error('푸시 알림 기기를 등록하지 못했습니다.');
  await registerNotificationDevice({ reservationId: session.reservationId, customerToken: session.token, deviceKey: deviceKey(), fcmToken, operationId: operationId() });
  saveSession({ ...session, notificationEnabled: true });

  if (!foregroundMessageListener) {
    messagingSdk.onMessage(messaging, (payload) => {
      const title = payload.notification?.title || `${settings?.serviceName || '학생회 부스'} 조리 완료`;
      const body = payload.notification?.body || '음식이 준비됐어요. 지금 받아 주세요.';
      showToast(body, 6000);
      if (Notification.permission === 'granted') new Notification(title, { body });
    });
    foregroundMessageListener = true;
  }
}

async function loadSettings() {
  const response = await getPublicSettings();
  settings = response.data;
  renderSettings();
}

function renderSettings() {
  if (!settings) return;
  const notice = qs('#global-notice');
  notice.textContent = settings.notice || '';
  show(notice, Boolean(settings.notice));
  const breakNotice = qs('#break-notice');
  if (settings.breakActive) {
    const end = new Date(settings.breakPlannedEndAt);
    const overdue = end.getTime() <= Date.now();
    breakNotice.textContent = overdue
      ? `부스가 잠시 쉬는 중이에요 · ${settings.breakReason} · 곧 다시 열어요.`
      : `부스가 잠시 쉬는 중이에요 · ${settings.breakReason} · 예정 ${end.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`;
  }
  show(breakNotice, Boolean(settings.breakActive));
}

function showForm() {
  show(qs('#landing-view'), false);
  show(qs('#form-view'), true);
  show(qs('#reservation-view'), false);
}

function showLanding() {
  show(qs('#landing-view'), true);
  show(qs('#form-view'), false);
  show(qs('#reservation-view'), false);
}

function formatRecoveryCode(value) {
  const code = String(value || '').replace(/[\s-]/g, '').toUpperCase();
  return code.match(/.{1,4}/g)?.join('-') || '';
}

function startTokenPolling() {
  clearInterval(recoveredTimer);
  const reservationId = session?.reservationId;
  const refresh = async () => {
    try {
      const response = await getCustomerReservation({ reservationId: session.reservationId, customerToken: session.token });
      if (session?.reservationId === reservationId) renderReservation(response.data.reservation, false);
    } catch (error) {
      if (error?.code?.includes('not-found') || error?.code?.includes('permission-denied')) {
        if (session?.reservationId !== reservationId) return;
        clearInterval(recoveredTimer);
        saveSession(null);
        if (session?.token) startTokenPolling(); else showLanding();
      }
      else showToast(friendlyError(error));
    }
  };
  refresh();
  recoveredTimer = setInterval(refresh, 3000);
}

async function startRecoveredPolling() {
  clearInterval(recoveredTimer);
  const reservationId = session?.reservationId;
  const refresh = async () => {
    try {
      const response = await lookupReservation({ studentId: session.studentId, studentName: session.studentName, recoveryCode: session.recoveryCode, operationId: operationId(), recordLookup: false });
      recoveredReservations = (response.data.reservations || [response.data.reservation]).map((item) => ({ ...item, studentId: session.studentId, studentName: session.studentName }));
      const reservation = recoveredReservations.find((item) => item.id === session.reservationId) || response.data.reservation;
      if (session?.reservationId === reservationId) renderReservation(reservation, true);
    } catch (error) {
      if (session?.reservationId !== reservationId) return;
      if (error?.code === 'functions/not-found') {
        recoveredReservations = [];
        clearInterval(recoveredTimer);
        saveSession(null);
        if (session?.token) startTokenPolling(); else showLanding();
      } else showToast(friendlyError(error));
    }
  };
  await refresh();
  if (session?.reservationId === reservationId) recoveredTimer = setInterval(refresh, 15000);
}

function renderReservation(reservation, recovered) {
  clearTimeout(noShowTimer);
  if (['picked_up', 'cancelled'].includes(reservation.currentStatus)) {
    saveSession(null);
    clearInterval(recoveredTimer);
    if (session?.token) startTokenPolling(); else showLanding();
    showToast(reservation.currentStatus === 'picked_up' ? '수령 처리가 완료되어 이 기기의 예약 표시를 정리했습니다.' : '처리된 예약이라 화면에서 정리했습니다.');
    return;
  }
  show(qs('#landing-view'), false);
  show(qs('#form-view'), false);
  show(qs('#reservation-view'), true);
  qs('#reservation-no').textContent = reservation.reservationNo;
  qs('#reservation-owner').textContent = `${reservation.studentIdNormalized} ${reservation.studentName} · ${reservation.menuName || settings?.serviceName || ''}`;
  const status = reservation.currentStatus;
  const panel = qs('#status-panel');
  const label = qs('#status-label');
  const value = qs('#status-value');
  const help = qs('#status-help');
  panel.dataset.tone = '';
  label.textContent = '예약 상태';
  help.textContent = '';

  if (status === 'payment_pending') {
    label.textContent = '결제 확인 중'; value.textContent = '대기열 등록 전'; help.textContent = '축제은행 결제 확인 후 자동으로 예약 대기열에 등록됩니다.';
  } else if (status === 'called' || status === 'preparing') {
    // `called` is retained for legacy records, but customer-facing status uses the new cooking-first flow.
    const ahead = Number(reservation.teamsAhead ?? 0);
    label.textContent = '조리 시작'; value.textContent = `앞에 ${ahead}팀`; help.textContent = '음식을 조리하고 있어요. 조리가 끝나면 이 화면에서 바로 알려드려요.';
  } else if (status === 'ready') {
    label.textContent = '조리 완료'; value.textContent = '음식이 준비됐어요'; help.textContent = '지금 부스로 와서 받아 주세요.'; panel.dataset.tone = 'success';
  } else if (status === 'waiting' || status === 'held') {
    const ahead = Number(reservation.teamsAhead ?? 0);
    label.textContent = status === 'held' ? '보류 후 대기 중' : '조리 준비 중'; value.textContent = `앞에 ${ahead}팀`; help.textContent = '조리 순서를 기다리고 있어요. 화면은 자동으로 갱신됩니다.';
  } else if (status === 'no_show') {
    const missedAt = new Date(reservation.missedAt);
    const grace = Number(settings?.noShowGraceSeconds || 60);
    const elapsed = Math.floor((Date.now() - missedAt.getTime()) / 1000);
    if (elapsed <= grace) { label.textContent = '차례를 놓쳤어요'; value.textContent = `${Math.max(0, grace - elapsed)}초 남음`; help.textContent = '지금 바로 부스 직원에게 말해 주세요.'; }
    else { label.textContent = '미수령'; value.textContent = '만료됨'; help.textContent = '수령 가능 시간이 지났습니다.'; panel.dataset.tone = 'danger'; }
  } else if (status === 'picked_up') {
    label.textContent = '처리 완료'; value.textContent = '수령 완료'; help.textContent = '이용해 주셔서 감사합니다.'; panel.dataset.tone = 'success';
  } else if (status === 'cancelled') {
    label.textContent = '예약 취소'; value.textContent = '취소됨'; help.textContent = reservation.cancelMemo === '재료 소진' ? '재료가 떨어져 예약이 취소됐어요.' : '예약이 취소되었습니다.'; panel.dataset.tone = 'danger';
  }

  const canCancel = !recovered && ['waiting', 'called', 'held'].includes(status) && Boolean(session?.token);
  const canPay = !recovered && status === 'payment_pending' && Boolean(session?.token);
  show(qs('#pay-button'), canPay);
  show(qs('#cancel-button'), canCancel && !reservation.paidWithPoints);
  show(qs('#bank-refund'), !recovered && reservation.paidWithPoints && ['waiting', 'called', 'held'].includes(status) && !reservation.cookingStartedAt);
  const canNotify = Boolean(session?.token) && 'Notification' in window && ['waiting', 'called', 'held', 'preparing', 'ready'].includes(status);
  show(qs('#notify-button'), canNotify);
  if (canNotify) {
    qs('#notify-button').textContent = session.notificationEnabled ? '조리 완료 푸시 알림 켜짐' : '조리 완료 푸시 알림 켜기';
    qs('#notify-button').disabled = session.notificationEnabled;
  }
  show(qs('#readonly-hint'), recovered);
  const recoveryCodeNote = qs('#recovery-code-note');
  const recoveryCode = formatRecoveryCode(session?.recoveryCode);
  qs('#reservation-recovery-code').textContent = recoveryCode;
  show(recoveryCodeNote, Boolean(recoveryCode));
  if (!recovered && session?.token) saveSession({ ...session, reservationNo: reservation.reservationNo, menuName: reservation.menuName });
  renderSavedReservations();
  if (status === 'no_show') noShowTimer = setTimeout(() => renderReservation(reservation, recovered), 1000);
}

qs('#reservation-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = qs('#lookup-button');
  const studentId = qs('#student-id').value.trim();
  const studentName = qs('#student-name').value.trim();
  const recoveryCode = qs('#recovery-code').value.trim();
  setBusy(button, true);
  try {
    const response = await lookupReservation({ studentId, studentName, recoveryCode, operationId: operationId(), recordLookup: true });
    recoveredReservations = (response.data.reservations || [response.data.reservation]).map((item) => ({ ...item, studentId, studentName }));
    session = { reservationId: response.data.reservation.id, studentId, studentName, recoveryCode, recovered: true };
    renderReservation(response.data.reservation, true);
    startRecoveredPolling();
    showToast('예약 정보를 불러왔어요.');
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { setBusy(button, false); }
});

qs('#cancel-button').addEventListener('click', () => qs('#cancel-dialog').showModal());
qs('#pay-button').addEventListener('click', async () => {
  try {
    setBusy(qs('#pay-button'), true, '결제 페이지 준비 중…');
    const result = await startReservationPayment({ reservationId: session.reservationId, customerToken: session.token });
    location.assign(result.data.paymentUrl);
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { setBusy(qs('#pay-button'), false); }
});
qs('#notify-button').addEventListener('click', async () => {
  try {
    setBusy(qs('#notify-button'), true, '알림 연결 중…');
    await registerPushDevice(true);
    qs('#notify-button').textContent = '조리 완료 푸시 알림 켜짐';
    qs('#notify-button').disabled = true;
    showToast('이 기기에 조리 완료 푸시 알림을 연결했습니다.');
  } catch (error) { showToast(error.message || '푸시 알림을 연결하지 못했습니다.', 5000); }
  finally { if (!session?.notificationEnabled) setBusy(qs('#notify-button'), false); }
});
qs('#cancel-dialog').addEventListener('close', async () => {
  if (qs('#cancel-dialog').returnValue !== 'confirm') return;
  try {
    setBusy(qs('#cancel-button'), true);
    await cancelReservation({ reservationId: session.reservationId, customerToken: session.token, operationId: operationId() });
    saveSession(null);
    showLanding();
    showToast('예약이 취소되었습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { setBusy(qs('#cancel-button'), false); }
});

qs('#saved-reservations').addEventListener('click', (event) => {
  const button = event.target.closest('[data-saved-reservation]');
  if (button) selectSession(button.dataset.savedReservation);
});

qs('#show-lookup-button').addEventListener('click', () => {
  showForm();
  setTimeout(() => qs('#student-id')?.focus(), 100);
});
// 왼쪽 아래 ← 버튼 하나로 뒤로 간다: 조회 화면에서는 예약 첫 화면, 그 밖에는 은행 홈
qs('.floating-back')?.addEventListener('click', (event) => {
  if (qs('#form-view').classList.contains('hidden')) return;
  event.preventDefault();
  showLanding();
});

qs('#copy-code-button').addEventListener('click', async () => {
  const code = qs('#reservation-recovery-code').textContent.trim();
  if (!code) return;
  try { await navigator.clipboard.writeText(code); showToast('조회 코드를 복사했어요.'); }
  catch { showToast('복사하지 못했어요. 화면을 캡처해 두세요.', 4000); }
});

// 이 탭에서 운영실에 로그인한 1급·2급 관리자에게는 첫 화면에 '예약 운영실' 버튼을 보여 준다.
// 로그인 기록(세션 저장소)이 없으면 직원용 Firebase 모듈을 아예 불러오지 않아 손님 화면은 가볍게 유지된다.
async function showStaffEntry() {
  if (!Object.keys(sessionStorage).some((key) => key.startsWith('firebase:authUser:'))) return;
  try {
    const [{ auth }, { onAuthStateChanged }] = await Promise.all([
      import('./firebase-staff.js?v=20261117-1'),
      import('https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js')
    ]);
    const user = await new Promise((resolve) => {
      let stop = null;
      stop = onAuthStateChanged(auth, (current) => { stop?.(); resolve(current); });
    });
    if (!user) return;
    await ensureAppCheck();
    const { data } = await httpsCallable(functions, 'getStaffSession')();
    const role = data?.profile?.role;
    if (role !== 'admin' && role !== 'staff') return;
    qs('#staff-entry-label').textContent = role === 'admin' ? '1급 관리자로 로그인됨' : '2급 관리자로 로그인됨';
    show(qs('#staff-entry'), true);
    show(qs('#staff-login-link'), false);
  } catch {
    // 직원 확인에 실패해도 손님 화면은 그대로 쓴다.
  }
}

initialize();
showStaffEntry();


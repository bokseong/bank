import { auth as bankAuth } from './firebase-staff.js?v=20261117-1';
await bankAuth.authStateReady();
import { functions, ensureAppCheck } from './firebase.js?v=20261117-1';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { reservationHours, watchReservationHours, qs, show, escapeHtml, operationId, friendlyError, showToast, setBusy } from './shared.js?v=20261211-window';

const STORAGE_KEY = 'bokseong-reservation-sessions-v2:' + bankAuth.currentUser?.uid;
const LEGACY_STORAGE_KEY = 'bokseong-reservation-session-v1:' + bankAuth.currentUser?.uid;
const lookupReservation = httpsCallable(functions, 'lookupReservation');
const getCustomerReservation = httpsCallable(functions, 'getCustomerReservation');
const cancelReservation = httpsCallable(functions, 'cancelOwnReservation');
const getPublicSettings = httpsCallable(functions, 'getPublicSettings');
const startReservationPayment = httpsCallable(functions, 'startReservationPayment');

let sessions = readSessions();
let session = sessions.find((item) => item?.token) || sessions[0] || null;
let settings = null;
let recoveredTimer = null;
let recoveredReservations = [];
let noShowTimer = null;
const refundReservation = httpsCallable(functions, 'requestReservationRefund', { limitedUseAppCheckTokens: true });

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
      show(qs('#reservation-hours'), false);
      qs('#landing-view .section-heading p').textContent = member ? '현재 계정 또는 모드에서는 개인 예약을 이용할 수 없습니다.' : '복성페이에 로그인한 뒤 예약을 이용하세요.';
      return;
    }
    await loadSettings();
    if (session?.reservationId && session?.token) startTokenPolling();
    else if (session?.studentName && session?.recoveryCode) startRecoveredPolling();
    else showLanding(false);
  } catch (error) {
    showLanding();
    qs('#reservation-hours').textContent = '예약 시간을 확인하지 못했습니다. 새로고침해 주세요.';
    showToast(friendlyError(error), 6000);
  } finally {
    show(qs('#loading-view'), false);
  }
}

async function loadSettings() {
  const response = await getPublicSettings();
  settings = response.data;
  renderSettings();
}

function renderSettings() {
  if (!settings) return;
  scheduleRefresh();
  qs('#reservation-hours').textContent = reservationHours(settings);
  const link = qs('#new-reservation');
  if (settings.acceptingNow) link.href = './reserve.html';
  else link.removeAttribute('href');
  show(link, settings.acceptingNow === true);
  renderQueue();
  const notice = qs('#global-notice');
  notice.textContent = settings.notice || '';
  show(notice, Boolean(settings.notice));
  const breakNotice = qs('#break-notice');
  if (settings.breakActive) {
    const end = new Date(settings.breakPlannedEndAt);
    const overdue = end.getTime() <= Date.now();
    breakNotice.textContent = !settings.breakPlannedEndAt
      ? `예약을 잠시 받지 않아요 · ${settings.breakReason} · 다시 열면 받을게요.`
      : overdue
      ? `부스가 잠시 쉬는 중이에요 · ${settings.breakReason} · 곧 다시 열어요.`
      : `부스가 잠시 쉬는 중이에요 · ${settings.breakReason} · 예정 ${end.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`;
  }
  show(breakNotice, Boolean(settings.breakActive));
}

// 예약 첫 화면의 '지금 대기 N팀'. 서버가 개수를 주지 않으면(이전 버전) 칸을 숨긴다.
function renderQueue() {
  const count = Number(settings?.waitingTeams);
  const known = Number.isInteger(count) && count >= 0;
  show(qs('#queue-status'), known);
  if (!known) return;
  show(qs('#queue-help'), settings.acceptingNow === true);
  qs('#queue-count').textContent = count ? `${count}팀` : '없음';
  const time = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  qs('#queue-help').textContent = `${count ? `지금 주문하면 앞에 ${count}팀이 있어요` : '지금 주문하면 바로 준비해요'} · ${time} 기준`;
}

const scheduleRefresh = watchReservationHours(() => settings, loadSettings,
  () => settings && !qs('#landing-view').classList.contains('hidden'));

function showLanding(refresh = true) {
  if (refresh && settings) loadSettings().catch(() => scheduleRefresh());
  show(qs('#landing-view'), true);
  show(qs('#reservation-view'), false);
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
    label.textContent = '결제 확인 중'; value.textContent = '대기열 등록 전'; help.textContent = '복성페이 결제 확인 후 자동으로 예약 대기열에 등록됩니다.';
  } else if (status === 'expired') {
    label.textContent = '결제 기한 만료'; value.textContent = '예약 미접수'; help.textContent = '결제 기한이 지나 예약이 접수되지 않았습니다. 다시 신청해 주세요.'; panel.dataset.tone = 'danger';
  } else if (status === 'held') {
    // 직원이 보류한 예약: 줄에서 빠져 따로 기다린다. 부스에 오면 바로 받을 수 있다.
    label.textContent = '보류 중'; value.textContent = '부스로 와 주세요'; help.textContent = '직원에게 예약번호를 말하면 바로 받을 수 있어요.';
  } else if (['called','preparing','ready','waiting'].includes(status)) {
    const ahead = Number(reservation.teamsAhead ?? 0);
    label.textContent = '수령 대기';
    value.textContent = ahead ? `앞에 ${ahead}팀` : '내 차례';
    help.textContent = ahead ? '차례가 되면 부스로 와 주세요.' : '지금 부스로 와 주세요.';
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
  const refund = qs('#refund-ticket');
  refund.dataset.transactionId = reservation.paymentTransactionId || '';
  show(refund, Boolean(reservation.paymentTransactionId) && !recovered);
  if (!recovered && session?.token) saveSession({ ...session, reservationNo: reservation.reservationNo, menuName: reservation.menuName });
  renderSavedReservations();
  if (status === 'no_show') noShowTimer = setTimeout(() => renderReservation(reservation, recovered), 1000);
}

qs('#refund-ticket').addEventListener('click', async ({ currentTarget: button }) => {
  const transactionId = button.dataset.transactionId;
  if (!transactionId || button.disabled || !window.confirm(`${qs('#reservation-no').textContent} 예약을 취소하고 결제한 포인트를 환불받을까요?`)) return;
  button.disabled = true;
  try {
    const { data } = await refundReservation({ transactionId });
    showToast(({ processing: '환불을 접수했습니다. 결제 내역에서 결과를 확인하세요.',
      approved: '환불이 완료되었습니다.', declined: '수령 완료 등으로 환불할 수 없는 예약입니다.' })[data.status], 5000);
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { button.disabled = false; }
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

// 왼쪽 위 ‹ 버튼: 예약 신청·결제 화면에서 돌아온 경우 기록을 되짚으면 그 화면으로 다시 가므로,
// 다른 화면(은행 홈, 부스 지도 등)에서 들어왔을 때만 기록을 되돌리고 그 밖에는 은행 홈으로 간다.
qs('.top-bar-back')?.addEventListener('click', (event) => {
  event.preventDefault();
  const from = document.referrer ? new URL(document.referrer) : null;
  const cameFromOutside = from && from.origin === location.origin && !from.pathname.includes('/reservation/') && !/payment|pay\.html/.test(from.pathname);
  if (cameFromOutside && history.length > 1) history.back();
  else location.assign('../index.html');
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


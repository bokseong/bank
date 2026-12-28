import { withProgress } from '../../action-progress.js';
import { auth as bankAuth } from './firebase-staff.js?v=20261213-session';
await bankAuth.authStateReady();
if (bankAuth.currentUser?.emailVerified === false) location.replace('../index.html');
import { functions, ensureAppCheck } from './firebase.js?v=20261213-session';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { reservationHours, watchReservationHours, ticketInfo, qs, show, escapeHtml, operationId, friendlyError, showToast, setBusy } from './shared.js?v=20261224-details';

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
let noShowTimer = null, paymentTimer;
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
  try {
    if (sessions.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    else localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch { showToast('이 기기에 예약 정보를 저장하지 못했어요. 내 대기 현황에서 확인해 주세요.'); }
}

function selectSession(reservationId) {
  const next = sessions.find((item) => item?.reservationId === reservationId)
    || recoveredReservations.find((item) => item.id === reservationId);
  if (!next) return;
  session = next.token ? next : { reservationId: next.id, studentId: next.studentId, studentName: next.studentName, recovered: true };
  if (session.token) startPolling();
  else startPolling(true);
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
    if (session?.reservationId && session?.token) startPolling();
    else if (session?.studentName && session?.recoveryCode) startPolling(true);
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
  qs('#reservation-hours').textContent = settings.onsiteOnly ? '현장 결제만 받습니다. 기존 예약은 조회할 수 있습니다.' : reservationHours(settings);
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
  clearInterval(paymentTimer);
  if (refresh && settings) loadSettings().catch(() => scheduleRefresh());
  show(qs('#landing-view'), true);
  show(qs('#reservation-view'), false);
}

// One request in flight per visible ticket. A previous ticket's response must
// never repaint the new selection or restart its timer.
let watchVersion=0;
let refreshTicket=null;
function stopPolling() {
  watchVersion++;
  clearTimeout(recoveredTimer);
  clearInterval(paymentTimer);
  clearTimeout(noShowTimer);
  refreshTicket=null;
}
function nextDelay(row) {
  if (row.currentStatus==='payment_pending') return Math.min(15000, Math.max(250, row.paymentRemainingMs ?? 3000));
  if (row.currentStatus==='held' || row.currentStatus==='no_show') return 15000;
  if (row.currentStatus==='called' || row.currentStatus==='ready') return 3000;
  const ahead=Number(row.teamsAhead);
  return ahead>=10 ? 30000 : ahead>=3 ? 15000 : ahead>=1 ? 5000 : 3000;
}
function startPolling(recovered=false) {
  stopPolling();
  const target=session, version=watchVersion;
  const current=()=>version===watchVersion && session?.reservationId===target.reservationId;
  let pending=false, failures=0;
  const refresh=async()=>{
    if(!current() || pending || document.hidden || navigator.onLine===false) return;
    clearTimeout(recoveredTimer);
    pending=true;
    let delay=15000;
    try {
      const response=recovered
        ? await lookupReservation({studentId:target.studentId,studentName:target.studentName,recoveryCode:target.recoveryCode,operationId:operationId(),recordLookup:false})
        : await getCustomerReservation({reservationId:target.reservationId,customerToken:target.token});
      if(!current() || document.hidden) return;
      let row=response.data.reservation;
      if(recovered) {
        recoveredReservations=(response.data.reservations || [row]).map(item=>({...item,studentId:target.studentId,studentName:target.studentName}));
        row=recoveredReservations.find(item=>item.id===target.reservationId) || row;
      }
      failures=0;
      delay=nextDelay(row);
      renderReservation(row,recovered);
    } catch(error) {
      if(!current()) return;
      if(['functions/not-found','functions/permission-denied'].includes(error?.code)) {
        stopPolling();
        if(recovered) recoveredReservations=[];
        saveSession(null);
        if(session?.token) startPolling(); else showLanding();
        return;
      }
      if(!failures) showToast(friendlyError(error));
      delay=Math.min(30000,3000*2**Math.min(failures++,4));
    } finally {
      pending=false;
      if(current() && !document.hidden && navigator.onLine!==false) recoveredTimer=setTimeout(refresh,delay);
    }
  };
  refreshTicket=refresh;
  void withProgress('예약 내역을 불러오고 있어요', refresh);
}
function resumeTicket() {
  clearTimeout(recoveredTimer);
  if(!document.hidden) void refreshTicket?.();
}
document.addEventListener('visibilitychange',resumeTicket);
window.addEventListener('online',resumeTicket);
window.addEventListener('pageshow',event=>{if(event.persisted) resumeTicket();});

function renderReservation(reservation, recovered) {
  clearInterval(paymentTimer);
  clearTimeout(noShowTimer);
  if (['picked_up', 'cancelled', 'expired'].includes(reservation.currentStatus)) {
    stopPolling();
    saveSession(null);
    if(reservation.currentStatus==='expired') {
      recoveredReservations=recoveredReservations.filter(item=>item.id!==reservation.id);
      showLanding();
      show(qs('#expired-checkout'),true);
      qs('#new-reservation').textContent='다시 예약하기';
      return;
    }
    if (session?.token) startPolling(); else showLanding();
    showToast(reservation.currentStatus === 'picked_up' ? '수령 완료 · 10분 이내에 거래 내역에서 환불을 요청할 수 있습니다.' : '처리된 예약이라 화면에서 정리했습니다.');
    return;
  }
  show(qs('#landing-view'), false);
  show(qs('#reservation-view'), true);
  qs('#reservation-no').textContent = reservation.reservationNo;
  qs('#reservation-owner').textContent = `${reservation.studentIdNormalized} ${reservation.studentName} · ${reservation.menuName || settings?.serviceName || ''}`;
  const detail = qs('#ticket-detail');
  if (detail.dataset.id !== reservation.id) detail.open = false;
  detail.dataset.id = reservation.id;
  qs('#ticket-fields').innerHTML = ticketInfo(reservation);
  const status = reservation.currentStatus;
  const panel = qs('#status-panel');
  const label = qs('#status-label');
  const value = qs('#status-value');
  const help = qs('#status-help');
  panel.dataset.tone = '';
  label.textContent = '예약 상태';
  help.textContent = '';

  if (status === 'payment_pending') {
    label.textContent = reservation.confirmingPayment ? '결제 완료' : '결제 확인 중'; value.textContent = reservation.confirmingPayment ? '대기열 등록 중' : '대기열 등록 전'; help.textContent = '복성페이 결제 확인 후 자동으로 예약 대기열에 등록됩니다.';
  } else if (status === 'held') {
    // 직원이 보류한 예약: 줄에서 빠져 따로 기다린다. 부스에 오면 바로 받을 수 있다.
    label.textContent = '보류 중'; value.textContent = '부스로 와 주세요'; help.textContent = '직원에게 예약번호를 말하면 바로 받을 수 있어요.';
  } else if (['called','preparing','ready','waiting'].includes(status)) {
    const ahead = Number(reservation.teamsAhead ?? 0);
    label.textContent = '수령 대기';
    value.textContent = ahead ? `앞에 ${ahead}팀` : '내 차례';
    help.textContent = ahead ? '차례가 되면 부스로 와 주세요.' : '지금 부스로 와 주세요.';
  } else if (status === 'no_show') {
    const until=performance.now()+Math.max(0,reservation.noShowRemainingMs || 0);
    const tick=()=>{
      const left=Math.max(0,Math.ceil((until-performance.now())/1000));
      label.textContent=left?'차례를 놓쳤어요':'미수령';
      value.textContent=left?left+'초 남음':'만료됨';
      help.textContent=left?'지금 바로 부스 직원에게 말해 주세요.':'수령 가능 시간이 지났습니다.';
      if(left) noShowTimer=setTimeout(tick,Math.min(1000,until-performance.now()));
      else panel.dataset.tone='danger';
    };
    tick();
  } else if (status === 'picked_up') {
    label.textContent = '처리 완료'; value.textContent = '수령 완료'; help.textContent = '이용해 주셔서 감사합니다.'; panel.dataset.tone = 'success';
  } else if (status === 'cancelled') {
    label.textContent = '예약 취소'; value.textContent = '취소됨'; help.textContent = reservation.cancelMemo === '재료 소진' ? '재료가 떨어져 예약이 취소됐어요.' : '예약이 취소되었습니다.'; panel.dataset.tone = 'danger';
  }

  const canCancel = !recovered && ['waiting', 'called', 'held'].includes(status) && Boolean(session?.token);
  const canPay = !recovered && !reservation.confirmingPayment && status === 'payment_pending' && Boolean(session?.token);
  show(qs('#pay-button'), canPay);
  if(status==='payment_pending' && Number.isFinite(reservation.paymentRemainingMs)) {
    const end=performance.now()+reservation.paymentRemainingMs;
    const tick=()=>{
      const left=Math.max(0,Math.ceil((end-performance.now())/1000));
      value.textContent=left?Math.floor(left/60)+'분 '+String(left%60).padStart(2,'0')+'초 남음':'결제 기한 만료';
      if(!left) {
        clearInterval(paymentTimer);
        show(qs('#pay-button'),false);
        help.textContent='서버에서 최종 결제 상태를 확인하고 있습니다.';
        void refreshTicket?.();
      }
    };
    paymentTimer=setInterval(tick,500);
    tick();
  }
  show(qs('#cancel-button'), canCancel && !reservation.paidWithPoints);
  show(qs('#bank-refund'), !recovered && reservation.paidWithPoints && ['waiting', 'called', 'held'].includes(status) && !reservation.cookingStartedAt);
  const refund = qs('#refund-ticket');
  refund.dataset.transactionId = reservation.paymentTransactionId || '';
  show(refund, Boolean(reservation.paymentTransactionId) && !recovered);
  if (!recovered && session?.token) saveSession({ ...session, reservationNo: reservation.reservationNo, menuName: reservation.menuName });
  renderSavedReservations();
}

qs('#refund-ticket').addEventListener('click', async ({ currentTarget: button }) => {
  const transactionId = button.dataset.transactionId;
  if (!transactionId || button.disabled || !window.confirm(`${qs('#reservation-no').textContent} 예약의 환불을 요청할까요? 학생회 승인 후 환불됩니다.`)) return;
  button.disabled = true;
  try {
    const { data } = await withProgress('환불을 처리하고 있어요', () => refundReservation({ transactionId }));
    showToast(({ awaiting_consent: '학생회 먹거리 부스의 환불 승인을 기다리고 있습니다.', processing: '환불을 접수했습니다. 결제 내역에서 결과를 확인하세요.',
      approved: '환불이 완료되었습니다.', declined: '기한이 지났거나 환불할 수 없는 예약입니다.' })[data.status], 5000);
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { button.disabled = false; }
});

qs('#cancel-button').addEventListener('click', () => qs('#cancel-dialog').showModal());
qs('#pay-button').addEventListener('click', async () => {
  try {
    setBusy(qs('#pay-button'), true, '결제 페이지 준비 중…');
    const result = await withProgress('결제를 준비하고 있어요', () => startReservationPayment({ reservationId: session.reservationId, customerToken: session.token }));
    location.assign(result.data.paymentUrl);
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { setBusy(qs('#pay-button'), false); }
});

qs('#cancel-dialog').addEventListener('close', async () => {
  if (qs('#cancel-dialog').returnValue !== 'confirm') return;
  try {
    setBusy(qs('#cancel-button'), true);
    await withProgress('예약을 취소하고 있어요', () => cancelReservation({ reservationId: session.reservationId, customerToken: session.token, operationId: operationId() }));
    stopPolling();
    saveSession(null);
    if(session?.token) startPolling(); else showLanding();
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

void withProgress('예약 정보를 확인하고 있어요', initialize);

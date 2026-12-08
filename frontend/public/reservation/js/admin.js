import { watchStaffAccess } from './staff-access.js';
import { functions } from './firebase.js?v=20261117-1';
import { auth, db } from './firebase-staff.js?v=20261117-1';
import { signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider, signOut } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { collection, doc, onSnapshot, orderBy, query, where } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { qs, qsa, show, escapeHtml, friendlyError, showToast, operationId, statusText, formatDateTime, toDateTimeLocal, seoulDateTimeToIso, setBusy } from './shared.js';
import { availableMenuItems } from './menu.js';

const updateSettings = httpsCallable(functions, 'updateSettings');
const manageBreak = httpsCallable(functions, 'manageBreak');
const exportCsv = httpsCallable(functions, 'exportCsv');
const staffAction = httpsCallable(functions, 'staffAction');
const undoReservationEvent = httpsCallable(functions, 'undoReservationEvent');
const setSoldOut = httpsCallable(functions, 'setSoldOut');

let settings = {};
let profile = null;
let reservations = [];
async function readHistory() {
  const uid = auth.currentUser?.uid;
  if (!uid || profile?.role !== 'admin') return null;
  try {
    const result = await httpsCallable(functions, 'recentReservationHistory')();
    return auth.currentUser?.uid === uid && profile?.role === 'admin' ? result.data.rows : null;
  } catch (error) { showToast(friendlyError(error), 5000); return null; }
}
let unsubscribers = [];
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

function orderText(item) {
  return Array.isArray(item.items) && item.items.length
    ? item.items.map((orderItem) => `${orderItem.name} ×${orderItem.quantity}`).join(', ')
    : item.menuName || settings.serviceName || '';
}

function loadAdmin(verifiedProfile) {
  profile = verifiedProfile;
  const isAdmin1 = profile.role === 'admin';
  qs('#admin-role-label').textContent = isAdmin1 ? (profile.absoluteAdmin ? '절대 관리자 · 1급' : '1급 관리자') : '2급 관리자';
  qs('#admin-scope-label').textContent = isAdmin1 ? '전체 예약을 관리합니다.' : '배정된 부스의 운영 화면을 이용하세요.';
  show(qs('#settings-link'), isAdmin1);
  qsa('.admin-only-control').forEach((element) => show(element, isAdmin1));
  ['#admin-history-button', '#admin-no-show-button', '#admin-sold-out-button'].forEach((selector) => show(qs(selector), isAdmin1));
  subscribeData();
}

function subscribeData() {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [
    onSnapshot(doc(db, 'settings', 'event'), (snapshot) => { settings = snapshot.data() || {}; renderSettings(); renderOperations(); }),
    subscribeReservations()
  ];
}

function subscribeReservations() {
  const reservationsQuery = query(collection(db, 'reservations'), orderBy('createdAt', 'desc'));
  return onSnapshot(reservationsQuery, (snapshot) => {
    reservations = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).sort((left, right) => {
      const leftTime = left.createdAt?.toMillis?.() || 0;
      const rightTime = right.createdAt?.toMillis?.() || 0;
      return rightTime - leftTime;
    });
    renderReservations(); renderStats(); renderOperations();
  }, (error) => showToast(friendlyError(error), 6000));
}

function renderStats() {
  const count = (statuses) => reservations.filter((item) => statuses.includes(item.currentStatus)).length;
  qs('#stat-waiting').textContent = count(['waiting', 'called', 'held', 'preparing', 'ready']);
  qs('#stat-picked').textContent = count(['picked_up']);
  qs('#stat-missed').textContent = count(['no_show', 'expired']);
  qs('#stat-cancelled').textContent = count(['cancelled']);
}

const IN_LINE = ['waiting', 'called', 'preparing', 'ready'];
// 줄 앞에서부터 이만큼은 순서와 상관없이 처리할 수 있다(서버 PROCESS_WINDOW와 같은 값).
const PROCESS_WINDOW = 10;
// 누른 처리는 이 시간 뒤에 서버로 보낸다. 그 안에 '되돌리기'를 누르면 보내지 않는다.
const UNDO_MS = 5000;
const ACTION_LABELS = { pickup: '수령 완료', no_show: '미수령', hold: '보류' };
const pending = new Map();

function activeQueue() {
  return reservations
    .filter((item) => IN_LINE.includes(item.currentStatus))
    .sort((a, b) => Number(a.queueOrder || 0) - Number(b.queueOrder || 0));
}

function heldList() {
  return reservations
    .filter((item) => item.currentStatus === 'held')
    .sort((a, b) => Number(a.queueOrder || 0) - Number(b.queueOrder || 0));
}

function queueRow(item, { position = null, actions = [] } = {}) {
  const waiting = pending.get(item.id);
  const onsite = item.paymentMethod === 'onsite' ? ' <b class="q-row__onsite">현장 결제</b>' : '';
  const head = `<div class="q-row__head">${position ? `<span class="q-row__pos">${position}</span>` : ''}<strong>${escapeHtml(item.reservationNo)}</strong><span>${escapeHtml(item.studentName)} · ${escapeHtml(item.studentIdNormalized)}</span></div>
    <p class="q-row__order">${escapeHtml(orderText(item))}${onsite}</p>`;
  let foot = '';
  if (waiting) {
    const left = Math.max(1, Math.ceil((waiting.at - Date.now()) / 1000));
    foot = `<div class="q-row__pending"><span>${ACTION_LABELS[waiting.action]} · <b data-countdown="${item.id}">${left}</b>초 뒤 반영</span><button type="button" class="q-btn q-btn--undo" data-q-undo="${item.id}">되돌리기</button></div>`;
  } else if (actions.length) {
    foot = `<div class="q-row__actions">${actions.map((action) => `<button type="button" class="q-btn${action === 'pickup' ? ' q-btn--pickup' : ''}" data-q-action="${action}" data-q-id="${item.id}">${ACTION_LABELS[action]}</button>`).join('')}</div>`;
  }
  return `<article class="q-row${waiting ? ' is-pending' : ''}${actions.length || waiting ? '' : ' q-row--later'}">${head}${foot}</article>`;
}

function renderBoard() {
  const queue = activeQueue();
  const held = heldList();
  const canAct = profile?.role === 'admin';
  qs('#admin-queue-count').textContent = queue.length;
  qs('#admin-held-count').textContent = held.length;
  const front = queue.slice(0, PROCESS_WINDOW).map((item, index) => queueRow(item, { position: index + 1, actions: canAct ? ['pickup', 'no_show', 'hold'] : [] })).join('');
  const later = queue.slice(PROCESS_WINDOW).map((item, index) => queueRow(item, { position: PROCESS_WINDOW + index + 1 })).join('');
  qs('#admin-queue-list').innerHTML = queue.length
    ? front + (later ? `<p class="q-list__divider">${PROCESS_WINDOW + 1}번째부터는 앞 팀이 빠지면 버튼이 생겨요</p>${later}` : '')
    : '<div class="empty-state">현재 대기 중인 팀이 없습니다.</div>';
  qs('#admin-held-list').innerHTML = held.length
    ? held.map((item) => queueRow(item, { actions: canAct ? ['pickup', 'no_show'] : [] })).join('')
    : '<div class="empty-state">보류한 팀이 없습니다.</div>';
}

function sendPending(id) {
  const item = pending.get(id);
  if (!item || item.sending) return;
  item.sending = true;
  clearTimeout(item.timer);
  staffAction({ reservationId: id, action: item.action, operationId: item.operationId })
    .then(() => showToast(`${item.reservationNo} ${ACTION_LABELS[item.action]} 처리했습니다.`))
    .catch((error) => showToast(`${item.reservationNo}: ${friendlyError(error)}`, 5000))
    .finally(() => { pending.delete(id); renderBoard(); });
}

function queueAction(id, action) {
  const reservation = reservations.find((item) => item.id === id);
  if (!reservation || pending.has(id)) return;
  pending.set(id, { action, at: Date.now() + UNDO_MS, operationId: operationId(), reservationNo: reservation.reservationNo, timer: setTimeout(() => sendPending(id), UNDO_MS) });
  renderBoard();
}

function renderOperations() {
  const accepting = settings.acceptingReservations === true;
  qs('#admin-accepting-label').textContent = accepting ? '예약 접수 중' : '예약 접수 중지됨';
  qs('#admin-accepting-help').textContent = accepting ? '고객 화면에서 새 예약을 신청할 수 있습니다.' : '기존 예약 조회와 대기열 처리는 계속됩니다.';
  qs('#open-reservations').disabled = accepting;
  qs('#close-reservations').disabled = !accepting;
  qs('#admin-no-show-count').textContent = reservations.filter((item) => item.currentStatus === 'no_show').length;

  const breakNotice = qs('#admin-break-notice');
  breakNotice.textContent = settings.breakActive ? `쉬는 중 · ${settings.breakReason || ''} · 예정 종료 ${formatDateTime(settings.breakPlannedEndAt)}` : '';
  show(breakNotice, Boolean(settings.breakActive));

  renderBoard();
}

function renderReservations() {
  const keyword = qs('#reservation-search').value.trim().toLowerCase();
  const menu = qs('#reservation-menu-filter').value;
  const filtered = reservations.filter((item) => (!menu || (item.items || []).some((orderItem) => orderItem.name === menu) || item.menuName === menu) && [item.reservationNo, item.studentIdNormalized, item.studentName, orderText(item)].some((value) => String(value || '').toLowerCase().includes(keyword)));
  const visible = filtered.slice(0, 100);
  const scope = '전체 예약';
  qs('#reservation-result-count').textContent = filtered.length > 100 ? `${scope} · 총 ${filtered.length}건 중 최근 100건을 표시합니다.` : `${scope} · 총 ${filtered.length}건`;
  qs('#admin-reservations').innerHTML = visible.map((item) => `<article class="data-row reservation-record">
    <div><strong>${escapeHtml(item.reservationNo)}</strong><span>학번: ${escapeHtml(item.studentIdNormalized)}</span><span>이름: ${escapeHtml(item.studentName)}</span></div>
    <div class="reservation-record__details"><span>주문 음식: ${escapeHtml(orderText(item))}</span><span>주문 가격: ${Number.isFinite(Number(item.menuPrice)) ? `${Number(item.menuPrice).toLocaleString('ko-KR')}원` : '가격 정보 없음'}</span><span>${item.paymentMethod === 'onsite' ? '<b style="color:#c62828">현장 결제</b> · ' : ''}${statusText(item.currentStatus)} · ${formatDateTime(item.createdAt)}</span></div>
  </article>`).join('') || '<div class="empty-state">검색 결과가 없습니다.</div>';
}

function renderSettings() {
  const form = qs('#settings-form');
  for (const name of ['eventName', 'serviceName', 'notice', 'noShowGraceSeconds', 'noShowListSeconds', 'maxHoldCount']) if (form.elements[name]) form.elements[name].value = settings[name] ?? '';
  const currentFilter = qs('#reservation-menu-filter').value;
  const menus = availableMenuItems().map((menu) => menu.name);
  qs('#reservation-menu-filter').innerHTML = '<option value="">전체 메뉴</option>' + menus.map((menu) => `<option value="${escapeHtml(menu)}">${escapeHtml(menu)}</option>`).join('');
  if (menus.includes(currentFilter)) qs('#reservation-menu-filter').value = currentFilter;
  form.elements.reservationStartAt.value = toDateTimeLocal(settings.reservationStartAt);
  form.elements.reservationEndAt.value = toDateTimeLocal(settings.reservationEndAt);
  form.elements.acceptingReservations.checked = settings.acceptingReservations === true;
  show(qs('#break-active-panel'), false);
  show(qs('#break-form'), false);
}

qsa('[data-tab]').forEach((button) => button.addEventListener('click', () => {
  qsa('[data-tab]').forEach((item) => item.classList.toggle('active', item === button));
  qsa('[data-panel]').forEach((panel) => show(panel, panel.dataset.panel === button.dataset.tab));
}));
qs('#reservation-search').addEventListener('input', renderReservations);
qs('#reservation-menu-filter').addEventListener('change', renderReservations);

// 대기열·보류 목록의 버튼: 바로 회색으로 바뀌고 5초 뒤 서버로 보낸다. 그 안에 되돌리기를 누르면 보내지 않는다.
['#admin-queue-list', '#admin-held-list'].forEach((selector) => qs(selector).addEventListener('click', (event) => {
  const actionButton = event.target.closest('[data-q-action]');
  const undoButton = event.target.closest('[data-q-undo]');
  if (actionButton) queueAction(actionButton.dataset.qId, actionButton.dataset.qAction);
  if (undoButton) {
    const item = pending.get(undoButton.dataset.qUndo);
    if (!item || item.sending) return;
    clearTimeout(item.timer);
    pending.delete(undoButton.dataset.qUndo);
    renderBoard();
    showToast(`${item.reservationNo} ${ACTION_LABELS[item.action]}을(를) 되돌렸습니다.`);
  }
}));
// 남은 초 표시만 1초마다 고친다.
setInterval(() => {
  pending.forEach((item, id) => {
    const element = document.querySelector(`[data-countdown="${id}"]`);
    if (element) element.textContent = String(Math.max(1, Math.ceil((item.at - Date.now()) / 1000)));
  });
}, 1000);
// 화면을 떠나거나 앱을 내리면 기다리던 처리를 바로 보낸다.
document.addEventListener('visibilitychange', () => { if (document.hidden) [...pending.keys()].forEach(sendPending); });
window.addEventListener('pagehide', () => [...pending.keys()].forEach(sendPending));

qs('#open-reservations').addEventListener('click', async () => {
  try { await setSoldOut({ mode: 'reopen', operationId: operationId() }); showToast('예약 접수를 시작했습니다.'); }
  catch (error) { showToast(friendlyError(error), 5000); }
});
qs('#close-reservations').addEventListener('click', async () => {
  if (!confirm('새 예약 접수를 중지할까요? 기존 대기 팀은 유지됩니다.')) return;
  try { await setSoldOut({ mode: 'stop_new', operationId: operationId() }); showToast('새 예약 접수를 중지했습니다.'); }
  catch (error) { showToast(friendlyError(error), 5000); }
});

qs('#admin-history-button').addEventListener('click', async () => {
  const events = await readHistory();
  if (!events) return;
  qs('#admin-dialog-title').textContent = '최근 처리 기록';
  qs('#admin-dialog-content').innerHTML = events.length ? events.map((item) => `
    <div class="data-row"><div><strong>${escapeHtml(item.eventNo)} · ${escapeHtml(item.reservationNo)} · ${statusText(item.type)}</strong><span>${formatDateTime(item.occurredAt)} · ${escapeHtml(item.actorNameSnapshot || '')}</span></div>
    ${item.undoable ? `<button class="button button--secondary" data-admin-undo="${item.id}">되돌리기</button>` : ''}</div>`).join('') : '<div class="empty-state">기록이 없습니다.</div>';
  qs('#admin-list-dialog').showModal();
});

qs('#admin-no-show-button').addEventListener('click', async () => {
  const events = await readHistory();
  if (!events) return;
  const recent = events.filter((item) => item.type === 'no_show');
  qs('#admin-dialog-title').textContent = '미수령 목록';
  qs('#admin-dialog-content').innerHTML = recent.length ? recent.map((item) => {
    const occurred = item.occurredAt?.toDate?.() || new Date(item.occurredAt);
    const elapsed = Math.floor((Date.now() - occurred.getTime()) / 1000);
    const canPickup = elapsed <= Number(settings.noShowGraceSeconds || 60);
    return `<div class="data-row"><div><strong>${escapeHtml(item.reservationNo)}</strong><span>${formatDateTime(item.occurredAt)} · ${canPickup ? `${Math.max(0, Number(settings.noShowGraceSeconds || 60) - elapsed)}초 남음` : '만료됨'}</span></div>${canPickup ? `<button class="button button--primary" data-admin-late-pickup="${item.reservationId}">수령</button>` : ''}</div>`;
  }).join('') : '<div class="empty-state">미수령 팀이 없습니다.</div>';
  qs('#admin-list-dialog').showModal();
});

qs('#admin-dialog-content').addEventListener('click', async (event) => {
  const undoButton = event.target.closest('[data-admin-undo]');
  const pickupButton = event.target.closest('[data-admin-late-pickup]');
  try {
    if (undoButton) {
      if (!confirm('이 기록을 되돌릴까요? 원래 기록은 삭제되지 않습니다.')) return;
      await undoReservationEvent({ eventId: undoButton.dataset.adminUndo, operationId: operationId() });
      qs('#admin-list-dialog').close(); showToast('되돌리기 기록을 추가했습니다.');
    }
    if (pickupButton) {
      await staffAction({ reservationId: pickupButton.dataset.adminLatePickup, action: 'pickup', operationId: operationId() });
      qs('#admin-list-dialog').close(); showToast('늦은 수령으로 처리했습니다.');
    }
  } catch (error) { showToast(friendlyError(error), 5000); }
});

qs('#admin-sold-out-button').addEventListener('click', () => {
  qs('#admin-sold-out-summary').textContent = `현재 대기 ${activeQueue().length}팀 · ${settings.acceptingReservations ? '예약 접수 중' : '새 예약 마감'}`;
  qs('#admin-sold-out-dialog').showModal();
});
qsa('[data-admin-mode]').forEach((button) => button.addEventListener('click', async () => {
  const cancelWaiting = button.dataset.adminMode === 'cancel_waiting';
  if (!confirm(cancelWaiting ? '대기 팀을 모두 재료 소진으로 취소할까요?' : '새 예약만 막을까요?')) return;
  try {
    await setSoldOut({ mode: button.dataset.adminMode, operationId: operationId() });
    qs('#admin-sold-out-dialog').close(); showToast('재료 소진 상태를 반영했습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); }
}));
qsa('[data-admin-close]').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));

qs('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = event.submitter; setBusy(button, true);
  const form = new FormData(event.currentTarget);
  try {
    await updateSettings({
      eventName: form.get('eventName'), serviceName: form.get('serviceName'), notice: form.get('notice'),
      reservationStartAt: seoulDateTimeToIso(form.get('reservationStartAt')), reservationEndAt: seoulDateTimeToIso(form.get('reservationEndAt')),
      noShowGraceSeconds: Number(form.get('noShowGraceSeconds')), noShowListSeconds: Number(form.get('noShowListSeconds')),
      maxHoldCount: Number(form.get('maxHoldCount')), acceptingReservations: event.currentTarget.elements.acceptingReservations.checked,
      operationId: operationId()
    }); showToast('설정을 저장했습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
});

qs('#break-minutes').addEventListener('input', (event) => { qs('#break-minutes-output').textContent = `${event.target.value}분`; });
qsa('.quick-reasons button').forEach((button) => button.addEventListener('click', () => { qs('#break-reason').value = button.textContent; }));
qs('#break-form').addEventListener('submit', async (event) => {
  event.preventDefault(); try { await manageBreak({ action: 'start', reason: qs('#break-reason').value.trim(), minutes: Number(qs('#break-minutes').value), operationId: operationId() }); showToast('쉬는 시간을 시작했습니다.'); } catch (error) { showToast(friendlyError(error), 5000); }
});
qs('#extend-break').addEventListener('click', async () => { try { await manageBreak({ action: 'extend', minutes: 5, operationId: operationId() }); showToast('5분 연장했습니다.'); } catch (error) { showToast(friendlyError(error)); } });
qs('#end-break').addEventListener('click', async () => { try { await manageBreak({ action: 'end', operationId: operationId() }); showToast('쉬는 시간을 끝냈습니다.'); } catch (error) { showToast(friendlyError(error)); } });

qsa('[data-export]').forEach((button) => button.addEventListener('click', async () => {
  setBusy(button, true, '생성 중…');
  try {
    const response = await exportCsv({ type: button.dataset.export });
    const blob = new Blob(['\uFEFF', response.data.content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = response.data.filename; link.click(); URL.revokeObjectURL(url);
    showToast(`${response.data.filename}을 내려받았습니다.`);
  } catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
}));

qs('#admin-login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); show(qs('#admin-login-error'), false);
  try { await signInWithEmailAndPassword(auth, qs('#admin-email').value.trim(), qs('#admin-password').value); }
  catch (error) { qs('#admin-login-error').textContent = friendlyError(error); show(qs('#admin-login-error'), true); }
});
qs('#admin-google-login').addEventListener('click', async () => {
  show(qs('#admin-login-error'), false); setBusy(qs('#admin-google-login'), true, 'Google 로그인 중…');
  try { await signInWithPopup(auth, googleProvider); }
  catch (error) { qs('#admin-login-error').textContent = friendlyError(error); show(qs('#admin-login-error'), true); }
  finally { setBusy(qs('#admin-google-login'), false); }
});
qs('#admin-logout').addEventListener('click', () => signOut(auth));
watchStaffAccess('admin', loadAdmin, () => {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
  profile = null;
});

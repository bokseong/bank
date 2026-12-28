import { withProgress } from '../../action-progress.js';
import { showStaffLoginError, watchStaffAccess } from './staff-access.js?v=20261213-session';
import { functions } from './firebase.js?v=20261213-session';
import { auth, db, signOutReservation } from './firebase-staff.js?v=20261213-session';
import { staffPasswordLogin } from '../../password-defense.js';
import { signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { collection, doc, onSnapshot, orderBy, query } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { reservationHours, qs, qsa, show, escapeHtml, friendlyError, showToast, operationId, statusText, ticketInfo, formatDateTime, setBusy } from './shared.js?v=20261224-details';
import { availableMenuItems } from './menu.js';

const staffAction = httpsCallable(functions, 'staffAction');
const undoReservationEvent = httpsCallable(functions, 'undoReservationEvent');
const manageBooth = httpsCallable(functions, 'manageBooth');

let settings = {};
let profile = null;
let reservations = [];
async function readHistory() {
  const uid = auth.currentUser?.uid;
  if (!uid || !['admin','staff'].includes(profile?.role)) return null;
  try {
    const result = await httpsCallable(functions, 'recentReservationHistory')();
    return auth.currentUser?.uid === uid && ['admin','staff'].includes(profile?.role) ? result.data.rows : null;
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
  qs('#admin-role-label').textContent = isAdmin1 ? (profile.absoluteAdmin ? '절대 관리자' : '관리자') : ['council','admin3'].includes(profile.bankRole) ? '학생회' : '축준위';
  qs('#admin-scope-label').textContent = isAdmin1 ? '전체 예약을 관리합니다.' : '학생회 먹거리 부스 예약을 조회하고 수령·보류·미수령을 처리합니다.';
  show(qs('#settings-link'), isAdmin1);
  show(qs('.booth-more'), isAdmin1);
  subscribeData();
  void syncMissedClock();
}

function subscribeData() {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [
    onSnapshot(doc(db, 'reservation/council/settings/event'), (snapshot) => { settings = snapshot.data() || {}; renderSettings(); renderOperations(); }),
    subscribeReservations()
  ];
}

function subscribeReservations() {
  const reservationsQuery = query(collection(db, 'reservation/council/tickets'), orderBy('createdAt', 'desc'));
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
// 누른 처리는 바로 서버로 보낸다. 되돌리기 어려운 처리(수령, 미수령)는 먼저 확인 창을 띄운다.
// 잘못 처리한 것은 '최근 기록'에서 되돌린다(수령은 되돌릴 수 없다).
const CONFIRM_TEXT = {
  pickup: (no) => `${no}을(를) 수령 완료로 처리할까요?\n수령 처리는 되돌릴 수 없어요.`,
  no_show: (no) => `${no}을(를) 미수령 처리할까요?\n남은 시간 안에 오면 미수령 목록에서 수령으로 바꿀 수 있어요.`,
};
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

function ticketCard(item, title) {
  return `<details class="order-card" data-ticket="${escapeHtml(item.id)}"><summary>${title}</summary><dl>${ticketInfo(item)}</dl></details>`;
}

// 실시간 목록 갱신과 미수령 카운트다운 중에도 펼친 주문은 유지한다.
function refreshCards(list, render) {
  const expanded = new Set(Array.from(list.querySelectorAll('details[open]'), d => d.dataset.ticket));
  render();
  if (expanded.size) list.querySelectorAll('details').forEach(d => { d.open = expanded.has(d.dataset.ticket); });
}
const SHORT_LABELS = { pickup: '수령', no_show: '미수령', hold: '보류' };
function queueRow(item, { position = null, actions = [] } = {}) {
  const waiting = pending.get(item.id);
  const onsite = item.paymentMethod === 'onsite' ? '<b class="q-row__onsite">현장</b> ' : '';
  const info = `${position ? `<span class="q-row__pos">${position}</span>` : ''}<div class="q-row__info"><strong>${escapeHtml(item.reservationNo)} <span>${escapeHtml(item.studentName)}</span></strong><small>${onsite}${escapeHtml(orderText(item))}</small></div>`;
  let side = '';
  if (actions.length) {
    side = `<div class="q-row__actions">${actions.map((action) => `<button type="button" class="q-btn q-btn--${action}" data-q-action="${action}" data-q-id="${item.id}"${waiting ? ' disabled' : ''} aria-label="${escapeHtml(item.reservationNo)} ${ACTION_LABELS[action]}">${SHORT_LABELS[action]}</button>`).join('')}</div>`;
  }
  return `<article class="q-row${waiting ? ' is-pending' : ''}${actions.length || waiting ? '' : ' q-row--later'}">${ticketCard(item, info)}${side}</article>`;
}

// 대기열 칸 위의 버튼(대기열·보류·미수령·최근 기록)으로 아래 목록을 바꾼다.
let boardView = 'queue';
let historyRows = null;
const BOARD_HELP = {
  queue: `앞 ${PROCESS_WINDOW}팀은 순서 없이 처리할 수 있습니다. 수령 완료는 되돌릴 수 없습니다. 다른 처리는 최근 기록에 ‘되돌리기’ 버튼이 있을 때만 취소할 수 있습니다.`,
  held: '보류한 팀은 줄에서 빠져 여기 모여요 · 와서 받으면 수령',
  no_show: '미수령 처리한 팀 · 남은 시간 안에 오면 수령으로 바꿀 수 있어요',
  history: '예약별 마지막 처리에 ‘되돌리기’ 버튼이 있을 때만 취소할 수 있습니다. 수령 완료는 되돌릴 수 없습니다.'
};

let serverAnchor=null, clockPending=false;
async function syncMissedClock() {
  if(clockPending || !profile || document.hidden) return;
  clockPending=true;
  try {
    const {data}=await httpsCallable(functions,'getPublicSettings')();
    if(Number.isFinite(data.serverNow)) serverAnchor=data.serverNow-performance.now();
  } catch(error) { showToast(friendlyError(error)); }
  finally { clockPending=false; renderBoard(); }
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) serverAnchor=null;
  else void syncMissedClock();
});
function missedRows() {
  if(serverAnchor===null) return [];
  const now=serverAnchor+performance.now();
  const grace=Math.max(10,Math.min(600,Math.trunc(settings.noShowGraceSeconds ?? 60)));
  const list=Math.max(grace,30,Math.min(3600,Math.trunc(settings.noShowListSeconds ?? 180)));
  return reservations.filter(item=>item.currentStatus==='no_show').map(item=>{
    const at=item.missedAt?.toMillis?.() || 0;
    return {...item,at,left:Math.max(0,Math.ceil((at+grace*1000-now)/1000))};
  }).filter(item=>item.at>0 && item.at+list*1000>now).sort((a,b)=>b.at-a.at);
}

function noShowRows(rows) {
  if(serverAnchor===null) return '<div class="empty-state">서버 시간을 확인하고 있습니다.</div>';
  return rows.length ? rows.map(item=>{
    const left=item.left;
    return `<article class="q-row">${ticketCard(item, `<div class="q-row__info"><strong>${escapeHtml(item.reservationNo)} · ${escapeHtml(item.studentName)}</strong><small>${escapeHtml(orderText(item))}</small><small>${formatDateTime(item.missedAt)} · ${left>0 ? left+'초 남음' : '만료됨'}</small></div>`)}${left>0 ? `<button type="button" class="q-btn q-btn--pickup" data-admin-late-pickup="${escapeHtml(item.id)}">수령</button>` : ''}</article>`;
  }).join('') : '<div class="empty-state">미수령 팀이 없습니다.</div>';
}

function historyInfo(event, title) {
  const ticket = reservations.find(r => r.id === event.reservationId || (r.reservationNo && r.reservationNo === event.reservationNo));
  return ticket ? ticketCard(ticket, title) : title;
}

function historyList() {
  return historyRows.length ? historyRows.map((item) => `<article class="q-row">${historyInfo(item, `<div class="q-row__info"><strong>${escapeHtml(item.reservationNo)} <span>${statusText(item.type)}</span></strong><small>${new Date(item.occurredAtKst || item.occurredAt).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'})} KST · ${escapeHtml(item.actorNameSnapshot || '처리자 미확인')}${item.actorUid ? ' · UID '+escapeHtml(item.actorUid) : ''}</small></div>`)}${item.undoable ? `<button type="button" class="q-btn" data-admin-undo="${escapeHtml(item.id)}">되돌리기</button>` : ''}</article>`).join('') : '<div class="empty-state">기록이 없습니다.</div>';
}

function renderBoard() {
  const queue = activeQueue();
  const held = heldList();
  const canAct = ['admin','staff'].includes(profile?.role);
  qs('#admin-queue-count').textContent = queue.length;
  qs('#admin-held-count').textContent = held.length;
  const missed=missedRows();
  qs('#admin-no-show-count').textContent = missed.length;
  qsa('[data-board]').forEach((button) => {
    const active = button.dataset.board === boardView;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  qs('#board-help').textContent = BOARD_HELP[boardView];
  const list = qs('#admin-queue-list');
  refreshCards(list, () => {
    if (boardView === 'held') {
      list.innerHTML = held.length
        ? held.map((item) => queueRow(item, { actions: canAct ? ['pickup', 'no_show'] : [] })).join('')
        : '<div class="empty-state">보류한 팀이 없습니다.</div>';
    } else if (boardView === 'no_show') {
      list.innerHTML = noShowRows(missed);
    } else if (boardView === 'history') {
      list.innerHTML = historyRows === null ? '<div class="empty-state">불러오는 중…</div>' : historyList();
    } else {
      const front = queue.slice(0, PROCESS_WINDOW).map((item, index) => queueRow(item, { position: index + 1, actions: canAct ? ['pickup', 'no_show', 'hold'] : [] })).join('');
      const later = queue.slice(PROCESS_WINDOW).map((item, index) => queueRow(item, { position: PROCESS_WINDOW + index + 1 })).join('');
      list.innerHTML = queue.length
        ? front + (later ? `<p class="q-list__divider">${PROCESS_WINDOW + 1}번째부터는 앞 팀이 빠지면 처리할 수 있어요</p>${later}` : '')
        : '<div class="empty-state">현재 대기 중인 팀이 없습니다.</div>';
    }
  });
}

async function loadHistory() {
  historyRows = null;
  renderBoard();
  historyRows = (await readHistory()) || [];
  renderBoard();
}

qsa('[data-board]').forEach((button) => button.addEventListener('click', () => {
  boardView = button.dataset.board;
  if (boardView === 'history') void withProgress('처리 기록을 불러오고 있어요', loadHistory);
  else renderBoard();
}));

// 상태 변경이 끝날 때까지 다른 줄의 동작도 막는다.
function queueAction(id, action) {
  const reservation = reservations.find((item) => item.id === id);
  if (!reservation || pending.has(id)) return;
  const ask = CONFIRM_TEXT[action];
  if (ask && !confirm(ask(reservation.reservationNo))) return;
  pending.set(id, { action });
  renderBoard();
  withProgress('예약 상태를 변경하고 있어요', () => staffAction({ reservationId: id, action, operationId: operationId() }))
    .then(() => showToast(`${reservation.reservationNo} ${ACTION_LABELS[action]} 처리했습니다.`))
    .catch((error) => showToast(`${reservation.reservationNo}: ${friendlyError(error)}`, 5000))
    .finally(() => { pending.delete(id); renderBoard(); });
}

function renderAvailability() {
  const pauses = activePauses();
  const breakNotice = qs('#admin-break-notice');
  const acceptingNow = settings.acceptingReservations === true && !settings.breakActive && !pauses.some(p => p.target === 'all');
  const hours = reservationHours({ ...settings, acceptingNow });
  const detail = pauses.map(p => `${targetName(p.target)}(${pauseLabel(p)})`).join(', ');
  breakNotice.textContent = detail ? `${hours} · 중지 메뉴 · ${detail}` : hours;
  show(breakNotice, true);
}

function renderOperations() {
  renderAvailability();
  renderBoard();
  renderBooth();
}

function renderReservations() {
  const keyword = qs('#reservation-search').value.trim().toLowerCase();
  const menu = qs('#reservation-menu-filter').value;
  const filtered = reservations.filter((item) => (!menu || (item.items || []).some((orderItem) => (orderItem.baseName || orderItem.name) === menu) || item.menuName === menu) && [item.reservationNo, item.studentIdNormalized, item.studentName, orderText(item)].some((value) => String(value || '').toLowerCase().includes(keyword)));
  const visible = filtered.slice(0, 100);
  const scope = '전체 예약';
  qs('#reservation-result-count').textContent = filtered.length > 100 ? `${scope} · 총 ${filtered.length}건 중 최근 100건을 표시합니다.` : `${scope} · 총 ${filtered.length}건`;
  const list = qs('#admin-reservations');
  refreshCards(list, () => {
    list.innerHTML = visible.map((item) => ticketCard(item, `<div class="record-row">
    <div class="record-row__top"><strong>${escapeHtml(item.reservationNo)}</strong><span>${escapeHtml(item.studentName)} ${escapeHtml(item.studentIdNormalized)}</span><em>${item.paymentMethod === 'onsite' ? '현장 · ' : ''}${statusText(item.currentStatus)}</em></div>
    <small>${escapeHtml(orderText(item))} · ${Number.isFinite(Number(item.menuPrice)) ? `${Number(item.menuPrice).toLocaleString('ko-KR')}원` : '가격 없음'} · ${formatDateTime(item.createdAt)}</small>
  </div>`)).join('') || '<div class="empty-state">검색 결과가 없습니다.</div>';
  });
}

function renderSettings() {
  const currentFilter = qs('#reservation-menu-filter').value;
  const menus = availableMenuItems().map((menu) => menu.name);
  qs('#reservation-menu-filter').innerHTML = '<option value="">전체 메뉴</option>' + menus.map((menu) => `<option value="${escapeHtml(menu)}">${escapeHtml(menu)}</option>`).join('');
  if (menus.includes(currentFilter)) qs('#reservation-menu-filter').value = currentFilter;
}

qsa('[data-tab]').forEach((button) => button.addEventListener('click', () => {
  if (button.dataset.tab === 'booth' && !['admin','staff'].includes(profile?.role)) return;
  qsa('[data-tab]').forEach((item) => item.classList.toggle('active', item === button));
  qsa('[data-panel]').forEach((panel) => show(panel, panel.dataset.panel === button.dataset.tab));
}));
qs('#reservation-search').addEventListener('input', renderReservations);
qs('#reservation-menu-filter').addEventListener('change', renderReservations);

// 대기열·보류 목록의 버튼: 누르면 바로 처리한다(수령·미수령은 확인 창을 먼저 띄운다).
qs('#admin-queue-list').addEventListener('click', (event) => {
  const actionButton = event.target.closest('[data-q-action]');
  if (actionButton) queueAction(actionButton.dataset.qId, actionButton.dataset.qAction);
});

// ── 설정 탭: 공지 · 접수 중지 ──
const PAUSE_REASONS = { sold_out: '재료 소진', break: '쉬는 시간', staff_change: '인원 교체', other: '기타' };
const toMillis = (value) => value === null || value === undefined ? null : value.toMillis?.() ?? (Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
const pauseLabel = (pause) => pause.reason === 'legacy' ? '예약 접수 꺼짐' : pause.reason === 'other' ? (pause.note || '기타') : PAUSE_REASONS[pause.reason] || '접수 중지';
const targetName = (target) => target === 'all' ? '부스 전체' : availableMenuItems().find((menu) => menu.id === target)?.name || target;

function activePauses() {
  const now = Date.now();
  const list = Object.entries(settings.pauses || {})
    .map(([target, pause]) => ({ target, ...pause, untilMs: toMillis(pause?.until) }))
    .filter((pause) => PAUSE_REASONS[pause.reason] && (pause.untilMs === null || pause.untilMs > now));
  // 예전 '새 예약 받기'를 꺼 둔 상태도 부스 전체 중지로 보여 주고, 다시 열기로 켤 수 있게 한다.
  if (settings.acceptingReservations === false && !list.some((pause) => pause.target === 'all')) list.push({ target: 'all', reason: 'legacy', untilMs: null });
  return list.sort((a, b) => (a.target === 'all' ? -1 : b.target === 'all' ? 1 : 0));
}

function untilText(untilMs) {
  if (untilMs === null) return '다시 열 때까지';
  const left = Math.max(1, Math.ceil((untilMs - Date.now()) / 60000));
  return `${new Date(untilMs).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}까지 · ${left}분 남음`;
}

let noticeDirty = false;
function renderBooth() {
  const input = qs('#notice-input');
  if (!noticeDirty && document.activeElement !== input) input.value = settings.notice || '';
  qs('#notice-length').textContent = `${input.value.length}/100`;
  const chosen = new Set(qsa('#pause-targets input:checked').map((item) => item.value));
  const targets = [['all', '부스 전체'], ...availableMenuItems().map((menu) => [menu.id, menu.name])];
  qs('#pause-targets').innerHTML = targets.map(([id, name]) => `<label class="chip"><input type="checkbox" name="pauseTarget" value="${escapeHtml(id)}" ${chosen.has(id) ? 'checked' : ''}><span>${escapeHtml(name)}</span></label>`).join('');
  const pauses = activePauses();
  qs('#pause-active').innerHTML = pauses.length ? pauses.map((pause) => `<div class="pause-item${pause.target === 'all' ? ' pause-item--all' : ''}">
      <div><strong>${escapeHtml(targetName(pause.target))} 중지</strong><span>${escapeHtml(pauseLabel(pause))} · ${untilText(pause.untilMs)}</span></div>
      <div class="pause-item__actions">${pause.untilMs === null ? '' : `<button type="button" class="button button--secondary" data-pause-extend="${escapeHtml(pause.target)}">+5분</button>`}<button type="button" class="button button--primary" data-pause-resume="${escapeHtml(pause.target)}">다시 열기</button></div>
    </div>`).join('') : '<p class="pause-active__none">별도로 중지된 메뉴가 없습니다.</p>';
}
setInterval(()=>{
  if(!profile || document.hidden) return;
  if(boardView==='no_show') renderBoard();
  else qs('#admin-no-show-count').textContent=missedRows().length;
},1000);
setInterval(()=>{if(profile && boardView==='no_show') void syncMissedClock();},60000);
setInterval(() => { if (document.hidden) return; renderAvailability(); if (!qs('[data-panel="booth"]').hidden && !qs('[data-panel="booth"]').classList.contains('hidden')) renderBooth(); }, 30000);

qs('#notice-input').addEventListener('input', () => { noticeDirty = true; qs('#notice-length').textContent = `${qs('#notice-input').value.length}/100`; });
async function saveNotice(notice) {
  try {
    await manageBooth({ action: 'notice', notice, operationId: operationId() });
    noticeDirty = false;
    qs('#notice-input').value = notice;
    showToast(notice ? '공지를 올렸습니다.' : '공지를 내렸습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); }
}
qs('#notice-form').addEventListener('submit', (event) => { event.preventDefault(); saveNotice(qs('#notice-input').value.trim()); });
qs('#notice-clear').addEventListener('click', () => { if (confirm('공지를 내릴까요?')) saveNotice(''); });

// '부스 전체'를 고르면 메뉴 선택은 풀고, 메뉴를 고르면 '부스 전체'를 푼다.
qs('#pause-targets').addEventListener('change', (event) => {
  const box = event.target;
  if (!box.checked) return;
  qsa('#pause-targets input').forEach((item) => { if (item !== box && (box.value === 'all' || item.value === 'all')) item.checked = false; });
});
qs('#pause-form').addEventListener('change', () => {
  const reason = qs('input[name="pauseReason"]:checked')?.value;
  const time = qs('input[name="pauseTime"]:checked')?.value;
  qs('#pause-note').hidden = reason !== 'other';
  qs('#pause-custom').hidden = time !== 'custom';
});
qs('#pause-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const targets = qsa('#pause-targets input:checked').map((item) => item.value);
  const reason = qs('input[name="pauseReason"]:checked')?.value;
  const time = qs('input[name="pauseTime"]:checked')?.value;
  const note = qs('#pause-note').value.trim();
  if (!targets.length) { showToast('중지할 대상을 골라 주세요.'); return; }
  if (reason === 'other' && !note) { showToast('기타 사유를 적어 주세요.'); qs('#pause-note').focus(); return; }
  const minutes = time === 'forever' ? null : time === 'custom' ? Number(qs('#pause-minutes').value) : Number(time);
  if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 600)) { showToast('시간은 1–600분으로 정해 주세요.'); return; }
  const what = targets.map(targetName).join(', ');
  const how = minutes === null ? '다시 열 때까지' : `${minutes}분 동안`;
  if (!confirm(`${what} 예약 접수를 ${how} 멈출까요?\n사유: ${reason === 'other' ? note : PAUSE_REASONS[reason]}\n이미 대기 중인 팀은 그대로입니다.`)) return;
  const button = qs('#pause-submit');
  setBusy(button, true);
  try {
    await manageBooth({ action: 'pause', targets, reason, note, minutes, operationId: operationId() });
    qsa('#pause-targets input').forEach((item) => { item.checked = false; });
    showToast(`${what} 접수를 멈췄습니다.`);
  } catch (error) { showToast(friendlyError(error), 5000); }
  finally { setBusy(button, false); }
});
qs('#pause-active').addEventListener('click', async (event) => {
  const resume = event.target.closest('[data-pause-resume]');
  const extend = event.target.closest('[data-pause-extend]');
  if (!resume && !extend) return;
  const target = (resume || extend).dataset[resume ? 'pauseResume' : 'pauseExtend'];
  try {
    await manageBooth({ action: resume ? 'resume' : 'extend', target, minutes: 5, operationId: operationId() });
    showToast(resume ? `${targetName(target)} 접수 중지를 해제했습니다. 예약 시간에 맞춰 접수됩니다.` : `${targetName(target)} 중지를 5분 늘렸습니다.`);
  } catch (error) { showToast(friendlyError(error), 5000); }
});

// 미수령·최근 기록 목록의 버튼(늦은 수령, 기록 되돌리기)
qs('#admin-queue-list').addEventListener('click', async (event) => {
  const undoButton = event.target.closest('[data-admin-undo]');
  const pickupButton = event.target.closest('[data-admin-late-pickup]');
  if (!undoButton && !pickupButton) return;
  try {
    if (undoButton) {
      if (!confirm('이 기록을 되돌릴까요? 원래 기록은 삭제되지 않습니다.')) return;
      await withProgress('예약 상태를 되돌리고 있어요', () => undoReservationEvent({ eventId: undoButton.dataset.adminUndo, operationId: operationId() }));
      showToast('되돌리기 기록을 추가했습니다.');
    }
    if (pickupButton) {
      if (!confirm('늦은 수령으로 처리할까요?\n수령 처리는 되돌릴 수 없어요.')) return;
      await withProgress('수령을 처리하고 있어요', () => staffAction({ reservationId: pickupButton.dataset.adminLatePickup, action: 'pickup', operationId: operationId() }));
      showToast('늦은 수령으로 처리했습니다.');
    }
    if(boardView==='history') loadHistory();
  } catch (error) { showToast(friendlyError(error), 5000); }
});



qs('#admin-login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); show(qs('#admin-login-error'), false);
  try { await staffPasswordLogin(auth, functions, httpsCallable, signInWithEmailAndPassword, qs('#admin-email'), qs('#admin-password')); }
  catch (error) { showStaffLoginError(error, 'admin'); }
});
qs('#admin-google-login').addEventListener('click', async () => {
  show(qs('#admin-login-error'), false); setBusy(qs('#admin-google-login'), true, 'Google 로그인 중…');
  try { await signInWithPopup(auth, googleProvider); }
  catch (error) { showStaffLoginError(error, 'admin'); }
  finally { setBusy(qs('#admin-google-login'), false); }
});
qs('#admin-logout').addEventListener('click', signOutReservation);
watchStaffAccess('admin', loadAdmin, () => {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
  profile = null;
});

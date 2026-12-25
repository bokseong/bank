export const ACTIVE_STATUSES = ['waiting', 'called', 'held'];

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function show(element, visible = true) {
  element?.classList.toggle('hidden', !visible);
}

export function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
}

export function operationId() {
  return crypto.randomUUID();
}

export function customerToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function formatDateTime(timestamp) {
  if (!timestamp) return '-';
  const date = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(date);
}

export function toDateTimeLocal(timestamp) {
  if (!timestamp) return '';
  const date = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// datetime-local has no timezone. Event settings are always entered as Korea time.
export function seoulDateTimeToIso(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return '';
  return `${text}:00+09:00`;
}

// The server decides availability. Refresh at the next boundary even on devices
// whose local time zone or wall clock differs from the event clock.
export function reservationHours(settings) {
  const { reservationStartAt: start, reservationEndAt: end } = settings;
  if (!start || !end) return '예약 접수 시간이 설정되지 않았습니다.';
  const now = settings.serverNow ?? Date.now();
  const from = start.toMillis?.() ?? Date.parse(start);
  const to = end.toMillis?.() ?? Date.parse(end);
  if (!(from < to)) return '예약 접수 시간을 확인해 주세요.';
  const state = now < from ? '접수 전' : now >= to ? '접수 마감'
    : settings.acceptingNow ? '접수 중' : '접수 중지';
  return `${state} · ${formatDateTime(start)} ~ ${formatDateTime(end)} (한국 시간)`;
}

export function watchReservationHours(getSettings, refresh, visible) {
  let timer;
  let pending = false;
  async function update() {
    if (document.hidden || !visible() || pending) return;
    pending = true;
    try { await refresh(); }
    catch { schedule(null); }
    finally { pending = false; }
  }
  function schedule(settings) {
    clearTimeout(timer);
    const now = settings?.serverNow ?? Date.now();
    const delays = [settings?.reservationStartAt, settings?.reservationEndAt, settings?.pause?.until,
      ...(settings?.menus || []).map(menu => menu.paused?.until)]
      .map(time => Date.parse(time) - now).filter(delay => delay > 0);
    timer = setTimeout(update, Math.min(30000, ...delays) + 50);
  }
  document.addEventListener('visibilitychange', update);
  window.addEventListener('pageshow', event => { if (event.persisted) update(); });
  return () => schedule(getSettings());
}

export function showToast(message, timeout = 3200) {
  const toast = qs('#toast');
  if (!toast) return;
  toast.textContent = message;
  show(toast, true);
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => show(toast, false), timeout);
}

export function friendlyError(error) {
  const code = error?.code?.replace('functions/', '') || '';
  const messages = {
    'invalid-argument': '입력 내용을 다시 확인해 주세요.',
    'failed-precondition': error?.message || '현재 상태에서는 처리할 수 없습니다.',
    'already-exists': error?.message || '이미 예약되어 있습니다.',
    'not-found': '예약 정보를 찾지 못했습니다.',
    'permission-denied': '이 작업을 할 권한이 없습니다.',
    'unauthenticated': '로그인이 필요합니다.',
    'resource-exhausted': '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.',
    'auth/invalid-credential': '이메일 또는 비밀번호가 맞지 않습니다.',
    'auth/user-disabled': '사용이 중지된 계정입니다.',
    'auth/unauthorized-domain': '이 도메인은 Firebase Authentication에 승인되지 않았습니다. 관리자에게 문의해 주세요.',
    'auth/operation-not-allowed': 'Google 로그인 제공업체가 아직 활성화되지 않았습니다.',
    'auth/argument-error': 'Google 로그인 초기화에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.',
    'auth/popup-blocked': '브라우저가 Google 로그인 창을 차단했습니다. 팝업을 허용해 주세요.',
    'auth/popup-closed-by-user': 'Google 로그인 창이 닫혔습니다. 다시 시도해 주세요.',
    'auth/cancelled-popup-request': '다른 Google 로그인 요청이 진행 중입니다.',
    'app-check-token-is-invalid': '기기 확인에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.'
  };
  return messages[code] || messages[error?.code] || error?.message || '처리 중 오류가 발생했습니다.';
}

export function setBusy(button, busy, label = '처리 중…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
  }
}

export function statusText(status) {
  return ({ waiting: '수령 대기', called: '지금 차례', held: '보류', preparing: '조리 중', ready: '조리 완료', picked_up: '수령 완료', no_show: '미수령', cancelled: '취소됨', expired: '만료됨', apply: '신청', cooking_start: '조리 시작', cooking_complete: '조리 완료', pickup: '수령', cancel: '취소', hold: '보류', undo: '되돌리기', relookup: '다시조회' })[status] || status;
}


export function ticketInfo(item) {
  const lines = item.items?.length
    ? item.items.map(i => i.name + ' ×' + i.quantity)
    : [item.menuName || '확인 불가'];
  const payment = item.confirmingPayment ? '결제 완료 · 대기열 등록 중'
    : item.menuPrice === 0 && (item.paymentStatus === 'paid' || item.paymentStatus === 'free') ? '무료(0원)'
    : {paid:'결제 완료', onsite_unpaid:'현장 미결제', pending:'미결제',
    checkout_created:'결제 대기', refund_authorized:'환불 승인', refunded:'환불 완료'}[item.paymentStatus];
  const fields = [
    ['주문자', item.studentName], ['상품', lines.join('\n')],
    ['주문 금액', Number.isFinite(item.menuPrice) ? item.menuPrice.toLocaleString('ko-KR')+'원' : null],
    ['결제 상태', payment || (item.paidWithPoints ? '결제 완료' : '확인 불가')],
    ['주문 시간 (KST)', formatDateTime(item.createdAt)], ['예약 상태', statusText(item.currentStatus)]
  ];
  return fields.map(([k,v]) => '<dt>'+k+'</dt><dd>'+escapeHtml(v || '확인 불가')+'</dd>').join('');
}

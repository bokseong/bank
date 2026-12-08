import { auth as bankAuth } from './firebase-staff.js?v=20261117-1';
await bankAuth.authStateReady();
import { functions, ensureAppCheck } from './firebase.js?v=20261117-1';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { qs, show, escapeHtml, customerToken, operationId, friendlyError, showToast, setBusy } from './shared.js';
import { availableMenuItems, findMenu, formatPrice } from './menu.js';

const STORAGE_KEY = 'bokseong-reservation-sessions-v2:' + bankAuth.currentUser?.uid;
const LEGACY_STORAGE_KEY = 'bokseong-reservation-session-v1:' + bankAuth.currentUser?.uid;
const getPublicSettings = httpsCallable(functions, 'getPublicSettings');
const createReservation = httpsCallable(functions, 'createReservation');
const startReservationPayment = httpsCallable(functions, 'startReservationPayment');
let settings = null;
let selectedItems = new Map();
let availableMenus = [];
let currentStep = 1;
let paymentInProgress = false;

const CONNECTION_WAIT_MESSAGE = '인터넷 연결중입니다. 잠시만 기다려 주세요.';

function isConnectionError(error) {
  const code = String(error?.code || '').replace('functions/', '');
  return ['unavailable', 'deadline-exceeded', 'internal', 'unknown'].includes(code)
    || /network|fetch|internet|connection/i.test(String(error?.message || ''));
}

function renderReservationScreen() {
  const menus = Array.isArray(settings?.menus) && settings.menus.length ? settings.menus : availableMenuItems();
  availableMenus = menus;
  renderMenus();
  const notice = qs('#reserve-notice');
  notice.textContent = settings?.notice || '';
  show(notice, Boolean(settings?.notice));
  qs('#reserve-state').textContent = settings?.backendUnavailable
    ? '메뉴를 미리 선택할 수 있습니다. 예약을 완료하려면 인터넷 연결이 필요합니다.'
    : settings?.acceptingNow ? '' : '현재 새 예약 접수가 중지되었습니다. 기존 예약은 조회할 수 있습니다.';
  show(qs('#reserve-state'), Boolean(settings?.backendUnavailable) || !settings?.acceptingNow);
  show(qs('#reserve-card'), true);
  show(qs('.floating-back'), false);
  updateSummary();
}

async function reconnectBackend() {
  try {
    await ensureAppCheck(true);
    const response = await getPublicSettings();
    settings = { ...response.data, backendUnavailable: false };
    renderReservationScreen();
    return true;
  } catch {
    showToast(CONNECTION_WAIT_MESSAGE, 5000);
    return false;
  }
}

function rememberReservation(value) {
  let sessions = [];
  try { sessions = JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch { sessions = []; }
  if (!Array.isArray(sessions)) sessions = [];
  sessions = [value, ...sessions.filter((item) => item?.reservationId !== value.reservationId)].slice(0, 10);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
  localStorage.removeItem(LEGACY_STORAGE_KEY);
}

function showStep(step) {
  currentStep = step;
  document.querySelectorAll('[data-kiosk-step]').forEach((panel) => show(panel, Number(panel.dataset.kioskStep) === step));
  document.querySelectorAll('[data-progress]').forEach((item) => {
    const itemStep = Number(item.dataset.progress);
    item.classList.toggle('active', itemStep === step);
    item.classList.toggle('complete', itemStep < step);
  });
  qs('#step-back-label').textContent = ['예약 홈', '메뉴 선택', '학생 정보'][step - 1];
  // 공지는 첫 단계에서만 보여 단계마다 화면 위를 차지하지 않게 한다.
  show(qs('#reserve-notice'), step === 1 && Boolean(settings?.notice));
  updateSummary();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function paymentMethod() {
  return qs('input[name="paymentMethod"]:checked')?.value || 'points';
}

// 화면 아래 고정 장바구니 바: 담은 개수·합계와 단계별 다음 버튼을 항상 보여 준다.
function updateSummary() {
  const items = orderItems();
  const count = items.reduce((total, item) => total + item.quantity, 0);
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  qs('#cart-count').textContent = count ? `${count}개 담음` : '담은 메뉴 없음';
  qs('#cart-total').textContent = formatPrice(total);
  const next = qs('#step-next');
  if (!settings?.acceptingNow && !settings?.backendUnavailable) { next.textContent = '지금은 예약을 받지 않아요'; next.disabled = true; return; }
  if (currentStep === 1) { next.textContent = count ? '다음' : '메뉴를 담아 주세요'; next.disabled = count === 0; }
  else if (currentStep === 2) { next.textContent = '다음'; next.disabled = false; }
  else { next.textContent = paymentMethod() === 'onsite' ? '현장 결제로 예약하기' : `${formatPrice(total)} 포인트로 결제`; next.disabled = count === 0; }
}

function orderItems() {
  return availableMenus
    .filter((menu) => selectedItems.has(menu.id))
    .map((menu) => ({ ...menu, quantity: selectedItems.get(menu.id) }));
}

// 모바일 메뉴는 한 줄 목록: 그림 · 이름/설명/가격 · 수량 조절(− 수량 +)
function renderMenus() {
  qs('#menu-options').innerHTML = availableMenus.map((menu) => {
    const quantity = selectedItems.get(menu.id) || 0;
    const name = escapeHtml(menu.name);
    const id = escapeHtml(menu.id);
    const image = findMenu(menu.id)?.image;
    const visual = image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy">` : escapeHtml(menu.emoji || '🍴');
    const stepper = quantity
      ? `<button type="button" class="stepper__button" data-minus="${id}" aria-label="${name} 하나 빼기">−</button><output class="stepper__count" aria-label="${name} ${quantity}개">${quantity}</output><button type="button" class="stepper__button" data-plus="${id}" aria-label="${name} 하나 더 담기">+</button>`
      : `<button type="button" class="stepper__add" data-plus="${id}" aria-label="${name} 담기">+ 담기</button>`;
    return `<li class="menu-row${quantity ? ' selected' : ''}"><span class="menu-row__visual" aria-hidden="true">${visual}</span><span class="menu-row__text"><strong>${name}</strong>${menu.description ? `<small>${escapeHtml(menu.description)}</small>` : ''}<b>${formatPrice(menu.price)}</b></span><span class="stepper">${stepper}</span></li>`;
  }).join('');
}

function changeQuantity(menuId, delta) {
  const current = selectedItems.get(menuId) || 0;
  const next = Math.max(0, Math.min(10, current + delta));
  if (next === 0) selectedItems.delete(menuId);
  else selectedItems.set(menuId, next);
  renderMenus();
  updateSummary();
}

async function initialize() {
  try {
    const { data } = await httpsCallable(functions,'getMemberSession')();
    if (!data.profile.canReserve) throw new Error('현재 계정 또는 모드에서는 예약할 수 없습니다.');
    for (const [selector, value] of [['#reserve-student-id', data.profile.studentId], ['#reserve-student-name', data.profile.name]]) {
      const field = qs(selector);
      field.value = value;
      field.readOnly = true;
    }
  } catch(error) {
    qs('#reserve-loading').textContent = bankAuth.currentUser ? friendlyError(error) : '은행에 로그인한 뒤 예약하세요.';
    return;
  }
  try {
    await ensureAppCheck();
    const response = await getPublicSettings();
    settings = { ...response.data, backendUnavailable: false };
    renderReservationScreen();
  } catch {
    settings = { acceptingNow: true, backendUnavailable: true, menus: availableMenuItems() };
    renderReservationScreen();
    showToast(CONNECTION_WAIT_MESSAGE, 5000);
  }
  finally { show(qs('#reserve-loading'), false); }
}

qs('#menu-options').addEventListener('click', (event) => {
  const plus = event.target.closest('[data-plus]');
  const minus = event.target.closest('[data-minus]');
  if (plus) changeQuantity(plus.dataset.plus, 1);
  if (minus) changeQuantity(minus.dataset.minus, -1);
});

['#reserve-student-id', '#reserve-student-name'].forEach((selector) => qs(selector).addEventListener('input', updateSummary));
document.querySelectorAll('input[name="paymentMethod"]').forEach((input) => input.addEventListener('change', updateSummary));
// 아래 바 왼쪽 버튼 하나로 뒤로 간다: 1단계에서는 예약 첫 화면, 그 뒤로는 이전 단계
qs('#step-back').addEventListener('click', () => { if (currentStep === 1) location.assign('./index.html'); else showStep(currentStep - 1); });

function goToConfirm() {
  const studentId = qs('#reserve-student-id');
  const studentName = qs('#reserve-student-name');
  if (!studentId.reportValidity() || !studentName.reportValidity()) return;
  const items = orderItems();
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  qs('#confirm-items').innerHTML = items.map((item) => `<li><span>${escapeHtml(item.name)} <b>×${item.quantity}</b></span><span>${formatPrice(item.price * item.quantity)}</span></li>`).join('');
  qs('#confirm-total').textContent = formatPrice(total);
  qs('#confirm-student').textContent = `${studentId.value.trim()} ${studentName.value.trim()}`;
  showStep(3);
}

async function submitReservation() {
  if (paymentInProgress) return;
  const method = paymentMethod();
  const items = orderItems().map((item) => ({ menuId: item.id, quantity: item.quantity }));
  if (!items.length) { showToast('메뉴를 먼저 선택해 주세요.'); showStep(1); return; }
  const studentId = qs('#reserve-student-id').value.trim();
  const studentName = qs('#reserve-student-name').value.trim();
  const token = customerToken();
  const button = qs('#step-next');
  paymentInProgress = true;
  qs('#step-back').disabled = true;
  setBusy(button, true);
  try {
    if (settings?.backendUnavailable && !(await reconnectBackend())) return;
    if (!settings?.acceptingNow) { showToast('현재 새 예약 접수가 중지되었습니다.'); return; }
    const response = await createReservation({ items, studentId, studentName, customerToken: token, paymentMethod: method, operationId: operationId() });
    rememberReservation({ reservationId: response.data.reservation.id, token, recoveryCode: response.data.recoveryCode, reservationNo: response.data.reservation.reservationNo, menuName: response.data.reservation.menuName });
    if (method === 'onsite') { location.assign('./index.html'); return; }
    const payment = await startReservationPayment({ reservationId: response.data.reservation.id, customerToken: token });
    location.assign(payment.data.paymentUrl);
  } catch (error) { showToast(isConnectionError(error) ? CONNECTION_WAIT_MESSAGE : friendlyError(error), 5000); }
  finally {
    setBusy(button, false);
    qs('#step-back').disabled = false;
    paymentInProgress = false;
    updateSummary();
  }
}

qs('#reserve-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (currentStep === 1) {
    if (!orderItems().length) { showToast('메뉴를 먼저 담아 주세요.'); return; }
    showStep(2);
    setTimeout(() => qs('#reserve-student-id').focus(), 250);
  } else if (currentStep === 2) goToConfirm();
  else submitReservation();
});

initialize();

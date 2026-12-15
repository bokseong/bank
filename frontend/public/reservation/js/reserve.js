import { withProgress } from '../../action-progress.js';
import { auth as bankAuth } from './firebase-staff.js?v=20261213-session';
await bankAuth.authStateReady();
if (bankAuth.currentUser?.emailVerified === false) location.replace('../index.html');
import { functions, ensureAppCheck } from './firebase.js?v=20261213-session';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { reservationHours, watchReservationHours, qs, show, escapeHtml, customerToken, operationId, friendlyError, showToast } from './shared.js?v=20261211-window';
import { availableMenuItems, findMenu, formatPrice } from './menu.js';
import { emptyChoices, hasOptions, isSingleFree, lineKey, lineName, linePrice, missingRequired, optionGroupsOf, startsFrom, toggleChoice } from './menu-options.js?v=20261215-options';

const STORAGE_KEY = 'bokseong-reservation-sessions-v2:' + bankAuth.currentUser?.uid;
const LEGACY_STORAGE_KEY = 'bokseong-reservation-session-v1:' + bankAuth.currentUser?.uid;
const boothId = new URLSearchParams(location.search).get('booth');
const desk = httpsCallable(functions,'festivalDesk');
const getPublicSettings = boothId ? () => desk({action:'catalog',boothId}) : httpsCallable(functions,'getPublicSettings');
let bookingOperation = operationId();
let bookingToken = customerToken();
function resetBooking() {
  bookingOperation = operationId();
  bookingToken = customerToken();
}
const createReservation = httpsCallable(functions, 'createReservation');
const startReservationPayment = httpsCallable(functions, 'startReservationPayment');
let settings = null;
let selectedItems = new Map();
let availableMenus = [];
let currentStep = 1;
let paymentInProgress = false;
let member = null;

const CONNECTION_WAIT_MESSAGE = '인터넷 연결중입니다. 잠시만 기다려 주세요.';

function isConnectionError(error) {
  const code = String(error?.code || '').replace('functions/', '');
  return ['unavailable', 'deadline-exceeded', 'internal', 'unknown'].includes(code)
    || /network|fetch|internet|connection/i.test(String(error?.message || ''));
}

let refreshVersion = 0;
const scheduleRefresh = watchReservationHours(() => settings, async () => {
  const version = ++refreshVersion;
  let response;
  try {
    response = await getPublicSettings();
  } catch {
    if (paymentInProgress || version !== refreshVersion) return;
    settings = {...settings, backendUnavailable:true};
    renderReservationScreen();
    return;
  }
  if (paymentInProgress || version !== refreshVersion) return;
  settings = response.data;
  renderReservationScreen();
}, () => member && !paymentInProgress);

function renderReservationScreen() {
  scheduleRefresh();
  const menus = Array.isArray(settings?.menus) ? settings.menus : [];
  const previousSize = selectedItems.size;
  for (const [key, line] of selectedItems) {
    const next = menus.find(menu => menu.id === line.id);
    if (!next || next.paused || next.productId !== line.productId || next.name !== line.name || next.price !== line.price || JSON.stringify(optionGroupsOf(next)) !== line.groups) selectedItems.delete(key);
  }
  const changed = previousSize !== selectedItems.size;
  if (changed) resetBooking();
  const redraw = changed || !availableMenus.length || JSON.stringify(availableMenus) !== JSON.stringify(menus);
  availableMenus = menus;
  if (boothId && settings?.boothName) {
    qs('.top-bar-title').textContent = settings.boothName + ' 예약';
    document.title = qs('.top-bar-title').textContent;
    qs('.top-bar-back').href = '../festival/';
  }
  if (redraw) renderMenus();
  if (currentStep > 1 && (changed || !settings.acceptingNow)) {
    if (qs('#order-dialog').open) qs('#order-dialog').close('cancel');
    showStep(1);
  }
  if (changed) showToast('변경된 상품을 장바구니에서 뺐어요. 메뉴와 금액을 다시 확인해 주세요.');
  const notice = qs('#reserve-notice');
  notice.textContent = settings?.notice || '';
  show(notice, currentStep === 1 && Boolean(settings?.notice));
  qs('#reserve-state').textContent = settings?.backendUnavailable
    ? '메뉴를 미리 선택할 수 있습니다. 예약을 완료하려면 인터넷 연결이 필요합니다.'
    : settings?.acceptingNow ? '' : settings?.pause ? `지금은 예약을 잠시 받지 않아요 · ${settings.pause.label} · ${pauseUntilText(settings.pause.until)}` : '현재 새 예약 접수가 중지되었습니다. 기존 예약은 조회할 수 있습니다.';
  if (!boothId && !settings?.backendUnavailable && !settings?.pause) qs('#reserve-state').textContent = reservationHours(settings);
  show(qs('#reserve-state'), !boothId || !settings?.acceptingNow || settings?.backendUnavailable);
  show(qs('#reserve-card'), true);
  updateSummary();
}

async function reconnectBackend() {
  try {
    await ensureAppCheck();
    const response = await getPublicSettings();
    settings = { ...response.data, backendUnavailable: false };
    renderReservationScreen();
    return true;
  } catch {
    showToast(CONNECTION_WAIT_MESSAGE, 5000);
    return false;
  }
}

function pauseUntilText(until) {
  if (!until) return '다시 열면 알려 드릴게요';
  return `${new Date(until).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}쯤 다시 열어요`;
}

function rememberReservation(value) {
  let sessions = [];
  try { sessions = JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch { sessions = []; }
  if (!Array.isArray(sessions)) sessions = [];
  sessions = [value, ...sessions.filter((item) => item?.reservationId !== value.reservationId)].slice(0, 10);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch { showToast('이 기기에 예약을 저장하지 못했어요. 내 대기 현황에서 확인해 주세요.'); }
}

function showStep(step) {
  currentStep = step;
  document.querySelectorAll('[data-kiosk-step]').forEach((panel) => show(panel, Number(panel.dataset.kioskStep) === step));
  document.querySelectorAll('[data-progress]').forEach((item) => {
    const itemStep = Number(item.dataset.progress);
    item.classList.toggle('active', itemStep === step);
    item.classList.toggle('complete', itemStep < step);
  });
  // 공지는 첫 단계에서만 보여 단계마다 화면 위를 차지하지 않게 한다.
  show(qs('#reserve-notice'), step === 1 && Boolean(settings?.notice));
  updateSummary();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// 화면 아래 고정 주문 버튼(배달 앱처럼): 담은 개수 배지와 '합계 + 다음 할 일'을 한 버튼에 보여 준다.
function updateSummary() {
  if (paymentInProgress) return;
  const items = orderItems();
  const count = items.reduce((total, item) => total + item.quantity, 0);
  const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const badge = qs('#cart-count');
  badge.textContent = String(count);
  badge.hidden = count === 0;
  const next = qs('#step-next');
  const label = qs('#step-next-label');
  if (!settings?.acceptingNow && !settings?.backendUnavailable) { label.textContent = '지금은 예약을 받지 않아요'; next.disabled = true; return; }
  if (!count) { label.textContent = '메뉴를 담아 주세요'; next.disabled = true; return; }
  label.textContent = currentStep === 1 ? `${formatPrice(total)} 주문하기` : total === 0 ? '0원 결제 확인으로 이동' : `${formatPrice(total)} 포인트로 결제하기`;
  next.disabled = false;
}

// 담은 줄. 같은 메뉴도 옵션이 다르면 다른 줄이다.
function orderItems() {
  return [...selectedItems.entries()].map(([key, line]) => {
    const menu = availableMenus.find((item) => item.id === line.id);
    return menu && { ...menu, key, choices: line.choices, quantity: line.quantity, unitPrice: linePrice(menu, line.choices), label: lineName(menu, line.choices) };
  }).filter(Boolean);
}
const countOf = (menuId) => orderItems().filter((item) => item.id === menuId).reduce((sum, item) => sum + item.quantity, 0);

// 모바일 메뉴는 한 줄 목록: 그림 · 이름/설명/가격 · 수량 조절(− 수량 +)
// 옵션 메뉴는 '+ 담기'로 옵션 창을 열고, 0원 상품(입장권)은 수량 대신 '선택'만 한다.
function renderMenus() {
  qs('#menu-options').innerHTML = availableMenus.map((menu) => {
    const quantity = countOf(menu.id);
    const name = escapeHtml(menu.name);
    const id = escapeHtml(menu.id);
    const plain = escapeHtml(lineKey(menu.id, []));
    const image = findMenu(menu.id)?.image;
    const visual = image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy">` : escapeHtml(menu.emoji || '🍴');
    const stepper = menu.paused
      ? `<span class="menu-row__paused">${escapeHtml(menu.paused.label)}<small>${menu.paused.until ? escapeHtml(pauseUntilText(menu.paused.until)) : '잠시 멈춤'}</small></span>`
      : hasOptions(menu)
      ? `<button type="button" class="stepper__add" data-pick="${id}" aria-label="${name} 옵션 고르고 담기">+ 담기${quantity ? ` <b class="stepper__badge">${quantity}</b>` : ''}</button>`
      : isSingleFree(menu)
      ? `<button type="button" class="stepper__select${quantity ? ' on' : ''}" data-toggle="${id}" aria-pressed="${quantity ? 'true' : 'false'}">${quantity ? '선택됨' : '선택'}</button>`
      : quantity
      ? `<button type="button" class="stepper__button" data-minus="${plain}" aria-label="${name} 하나 빼기">−</button><output class="stepper__count" aria-label="${name} ${quantity}개">${quantity}</output><button type="button" class="stepper__button" data-plus="${plain}" aria-label="${name} 하나 더 담기">+</button>`
      : `<button type="button" class="stepper__add" data-add="${id}" aria-label="${name} 담기">+ 담기</button>`;
    const price = isSingleFree(menu) ? '0원 · 1장씩' : formatPrice(menu.price) + (startsFrom(menu) ? '부터' : '');
    const lines = hasOptions(menu) ? orderItems().filter((item) => item.id === menu.id).map((item) => {
      const key = escapeHtml(item.key), label = escapeHtml(item.label);
      return `<li><span>${label}<small>${formatPrice(item.unitPrice)}</small></span><span class="stepper"><button type="button" class="stepper__button" data-minus="${key}" aria-label="${label} 하나 빼기">−</button><output class="stepper__count">${item.quantity}</output><button type="button" class="stepper__button" data-plus="${key}" aria-label="${label} 하나 더 담기">+</button></span></li>`;
    }).join('') : '';
    return `<li class="menu-row${quantity ? ' selected' : ''}${menu.paused ? ' is-paused' : ''}"><span class="menu-row__visual" aria-hidden="true">${visual}</span><span class="menu-row__text"><strong>${name}</strong>${menu.description ? `<small>${escapeHtml(menu.description)}</small>` : ''}<b>${price}</b></span><span class="stepper">${stepper}</span>${lines ? `<ul class="menu-row__lines">${lines}</ul>` : ''}</li>`;
  }).join('');
}

function addLine(menuId, choices = []) {
  const menu = availableMenus.find((item) => item.id === menuId);
  if (!menu || menu.paused) return;
  const key = lineKey(menuId, choices);
  const current = selectedItems.get(key);
  if (current) { changeQuantity(key, 1); return; }
  const lines = orderItems();
  if (selectedItems.size >= 10 || lines.reduce((sum, item) => sum + item.quantity, 0) >= 30) {
    showToast('한 예약에는 최대 10종류, 총 30개까지 담을 수 있어요.');
    return;
  }
  resetBooking();
  selectedItems.set(key, { id: menuId, productId: menu.productId, name: menu.name, price: menu.price, groups: JSON.stringify(optionGroupsOf(menu)), choices, quantity: 1 });
  renderMenus();
  updateSummary();
}

function changeQuantity(key, delta) {
  const line = selectedItems.get(key);
  if (!line) return;
  const menu = availableMenus.find((item) => item.id === line.id);
  if (!menu || menu.paused) return;
  const cap = isSingleFree(menu) || linePrice(menu, line.choices) === 0 ? 1 : 10;
  const next = Math.max(0, Math.min(cap, line.quantity + delta));
  if (delta > 0 && orderItems().reduce((sum, item) => sum + item.quantity, 0) >= 30) {
    showToast('한 예약에는 최대 10종류, 총 30개까지 담을 수 있어요.');
    return;
  }
  if (next === line.quantity) { if (delta > 0 && cap === 1) showToast('0원 상품은 1개씩만 받을 수 있어요.'); return; }
  resetBooking();
  if (next === 0) selectedItems.delete(key);
  else selectedItems.set(key, { ...line, quantity: next });
  renderMenus();
  updateSummary();
}

// 옵션 고르기 창(아래에서 올라옴). 객관식은 동그라미, 체크박스는 네모.
function openOptionSheet(menuId) {
  const menu = availableMenus.find((item) => item.id === menuId);
  if (!menu || menu.paused) return;
  let choices = emptyChoices(menu);
  const dialog = qs('#option-sheet');
  const draw = () => {
    const missing = missingRequired(menu, choices);
    dialog.innerHTML = `<form method="dialog" class="option-sheet__panel"><span class="option-sheet__grip" aria-hidden="true"></span>
      <h2>${escapeHtml(menu.name)}</h2><p class="option-sheet__sub">${escapeHtml([menu.description, formatPrice(menu.price)].filter(Boolean).join(' · '))}</p>
      ${optionGroupsOf(menu).map((group, gi) => `<fieldset class="option-sheet__group"><legend>${escapeHtml(group.name)} <small class="${group.required ? 'req' : ''}">${group.required ? (group.multi ? '하나 이상 꼭 골라 주세요' : '꼭 하나 골라 주세요') : (group.multi ? '여러 개 고를 수 있어요' : '고르지 않아도 돼요')}</small></legend>
        ${group.options.map((option, oi) => { const on = choices[gi].includes(oi); return `<button type="button" role="${group.multi ? 'checkbox' : 'radio'}" aria-checked="${on}" class="option-sheet__choice${on ? ' on' : ''}${group.multi ? ' multi' : ''}" data-group="${gi}" data-option="${oi}"><i aria-hidden="true"></i><span>${escapeHtml(option.name)}</span><small>+${formatPrice(option.extra)}</small></button>`; }).join('')}
      </fieldset>`).join('')}
      <div class="option-sheet__actions"><button type="button" class="option-sheet__close" data-close>닫기</button><button type="button" class="option-sheet__add" data-confirm ${missing.length ? 'disabled' : ''}>${missing.length ? `${escapeHtml(missing[0])}을(를) 골라 주세요` : `${formatPrice(linePrice(menu, choices))} 담기`}</button></div></form>`;
  };
  dialog.onclick = (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) { dialog.close(); return; }
    const choice = event.target.closest('[data-group]');
    if (choice) { choices = toggleChoice(menu, choices, Number(choice.dataset.group), Number(choice.dataset.option)); draw(); return; }
    if (event.target.closest('[data-confirm]') && !missingRequired(menu, choices).length) { dialog.close(); addLine(menuId, choices); }
  };
  draw();
  dialog.showModal();
}

async function initialize() {
  try {
    const { data } = await httpsCallable(functions,'getMemberSession')();
    if (!data.profile.canReserve) throw new Error('현재 계정 또는 모드에서는 예약할 수 없습니다.');
    // 주문자는 로그인한 은행 계정으로 정해진다(서버도 계정의 학번·이름을 쓴다).
    member = { uid: data.profile.uid, studentId: String(data.profile.studentId || ''), name: String(data.profile.name || '') };
  } catch(error) {
    qs('#reserve-loading').textContent = bankAuth.currentUser ? friendlyError(error) : '복성페이에 로그인한 뒤 예약하세요.';
    return;
  }
  try {
    await ensureAppCheck();
    const response = await getPublicSettings();
    settings = { ...response.data, backendUnavailable: false };
    renderReservationScreen();
  } catch {
    if (boothId) {
      settings = { acceptingNow:false, menus:[] };
      renderReservationScreen();
      qs('#reserve-state').textContent = '부스 상품을 불러오지 못했습니다. 새로고침해 주세요.';
      show(qs('#reserve-state'), true);
      return;
    }
    settings = { acceptingNow: true, backendUnavailable: true, menus: availableMenuItems() };
    renderReservationScreen();
    showToast(CONNECTION_WAIT_MESSAGE, 5000);
  }
  finally { show(qs('#reserve-loading'), false); }
}

qs('#menu-options').addEventListener('click', (event) => {
  const plus = event.target.closest('[data-plus]');
  const minus = event.target.closest('[data-minus]');
  const add = event.target.closest('[data-add]');
  const pick = event.target.closest('[data-pick]');
  const toggle = event.target.closest('[data-toggle]');
  if (plus) changeQuantity(plus.dataset.plus, 1);
  if (minus) changeQuantity(minus.dataset.minus, -1);
  if (add) addLine(add.dataset.add);
  if (pick) openOptionSheet(pick.dataset.pick);
  if (toggle) {
    const key = lineKey(toggle.dataset.toggle, []);
    if (selectedItems.has(key)) changeQuantity(key, -1); else addLine(toggle.dataset.toggle);
  }
});

// 아래 바 왼쪽 ← 버튼: 2단계에서는 메뉴 선택으로, 1단계에서는 들어온 화면으로 돌아간다.
// 예약 첫 화면에서 왔으면 기록을 되돌려(history.back) 첫 화면의 ← 가 다시 이 화면으로 오지 않게 한다.
qs('#step-back').addEventListener('click', () => {
  if (currentStep > 1) { showStep(currentStep - 1); return; }
  const from = document.referrer ? new URL(document.referrer) : null;
  if (from && from.origin === location.origin && history.length > 1) history.back();
  else location.assign('./index.html');
});

function goToConfirm() {
  const items = orderItems();
  const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  qs('#confirm-items').innerHTML = items.map((item) => `<li><span>${escapeHtml(item.label)} <b>×${item.quantity}</b></span><span>${formatPrice(item.unitPrice * item.quantity)}</span></li>`).join('');
  qs('#confirm-total').textContent = formatPrice(total);
  qs('#confirm-student').textContent = [member?.studentId, member?.name].filter(Boolean).join(' ') || '-';
  showStep(2);
}

async function submitReservation() {
  if (paymentInProgress) return;
  const items = orderItems().map((item) => ({ menuId: item.id, quantity: item.quantity }));
  if (!items.length) { showToast('메뉴를 먼저 선택해 주세요.'); showStep(1); return; }
  const token = bookingToken;
  refreshVersion++;
  const button = qs('#step-next');
  paymentInProgress = true;
  qs('#step-back').disabled = true;
  // setBusy는 버튼 안 내용을 통째로 바꿔 개수 배지가 사라지므로 글자만 바꾼다.
  button.disabled = true;
  qs('#step-next-label').textContent = '결제 준비 중…';
  try {
    if (settings?.backendUnavailable && !(await reconnectBackend())) return;
    if (token !== bookingToken || currentStep !== 2) return;
    if (bankAuth.currentUser?.uid !== member.uid) throw new Error('로그인 계정이 변경되었습니다. 새로고침해 주세요.');
    if (!settings?.acceptingNow) { showToast('현재 새 예약 접수가 중지되었습니다.'); return; }
    if (boothId) {
      const lines = orderItems().map(item => ({index:Number(item.id),productId:item.productId,name:item.name,price:item.price,quantity:item.quantity,...(item.choices.length ? {choices:item.choices} : {})}));
      const {data} = await desk({action:'reserve',boothId,items:lines,operationId:bookingOperation});
      const target = new URL(data.orderId ? '../payment.html' : '../reservations.html', location.href);
      if (data.orderId) target.search = new URLSearchParams({orderId:data.orderId,shopId:data.shopId});
      location.assign(target);
      return;
    }
    const response = await createReservation({ items, customerToken: token, paymentMethod: 'points', operationId: bookingOperation });
    rememberReservation({ reservationId: response.data.reservation.id, token, reservationNo: response.data.reservation.reservationNo, menuName: response.data.reservation.menuName });
    const payment = await startReservationPayment({ reservationId: response.data.reservation.id, customerToken: token });
    location.assign(payment.data.paymentUrl);
  } catch (error) { showToast(isConnectionError(error) ? CONNECTION_WAIT_MESSAGE : friendlyError(error), 5000); }
  finally {
    qs('#step-back').disabled = false;
    paymentInProgress = false;
    scheduleRefresh();
    updateSummary();
  }
}

qs('#reserve-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!settings?.acceptingNow && !settings?.backendUnavailable) return;
  if (currentStep === 1) {
    if (!orderItems().length) { showToast('메뉴를 먼저 담아 주세요.'); return; }
    goToConfirm();
  } else confirmOrder();
});

// 결제 직전에 '주문하시겠습니까?' 팝업으로 한 번 더 확인한다.
function confirmOrder() {
  if (paymentInProgress) return;
  const total = orderItems().reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  qs('#order-dialog-text').textContent = total === 0 ? '다음 결제 화면에서 상품과 수량을 확인하면 포인트 차감 없이 접수돼요.' : `합계 ${formatPrice(total)}을 복성페이 포인트로 결제해요.`;
  qs('#order-dialog').returnValue = ''; // Esc로 닫으면 이전 값이 남으므로 비운다.
  qs('#order-dialog').showModal();
}
qs('#order-dialog').addEventListener('close', () => {
  if (qs('#order-dialog').returnValue === 'confirm') void withProgress('예약과 결제를 준비하고 있어요', submitReservation);
});

void withProgress('예약 메뉴를 불러오고 있어요', initialize);

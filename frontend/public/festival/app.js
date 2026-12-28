import { shortcutProfile } from '../account-shortcuts.js';
import { withProgress } from '../action-progress.js';
import { renderShortcuts } from '../shortcut-nav.js';
import { profileAccess } from '../profile-access.js?v=20261213-session';
import { functions, ensureAppCheck } from '../reservation/js/firebase.js?v=20261213-session';
import { auth } from '../reservation/js/firebase-staff.js?v=20261213-session';
import { getFirestore, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const listBooths = httpsCallable(functions, 'listFestivalBooths');
// 부스 관리는 은행 앱 '부스 관리' 화면에서만 한다. 지도는 관리 권한이 있는 사람에게 바로가기만 보여 준다.
const listDeskChoices = () => httpsCallable(functions, 'festivalDesk')({ action: 'choices' });
const getCouncilSettings = httpsCallable(functions, 'getPublicSettings');
// 학생회 먹거리 부스는 부스 목록(info/booths)이 아니라 예약 시스템에서 운영하므로 1층 연수실에 따로 붙인다.
const COUNCIL_ROOM = { roomId: 'training', floor: 1 };
const DONATION = { id: 'council-donate', name: '학생회 기부 부스', category: '학생회', floor: 2, roomId: 'ttoring-bridge', placeName: '연결복도(또링또링)' };
// 정원의 추첨 행사와 실제 입점 부스를 구분한다.
const GARDEN = {
  id: 'garden', floor: 1, name: '가온 중앙 정원',
  events: [
    { emoji: '🎁', name: '빙고 추첨', when: '점심시간 (정확한 시간은 정해지면 알려 드려요)' },
  ],
  keywords: ['추첨', '빙고', '경품', '정원'],
};
function gardenDetail() {
  $('#detail-body').innerHTML = `<h2>${esc(GARDEN.name)}</h2><p>1층 · 학생회 행사 장소</p><ul class="spot-events">${GARDEN.events.map(e => `<li><span aria-hidden="true">${e.emoji}</span><span><b>${esc(e.name)}</b><small>${esc(e.when)}</small></span></li>`).join('')}</ul>`;
  showSpotBooths(booths.filter(b => b.floor === GARDEN.floor && b.roomId === GARDEN.id));
}
function showSpotBooths(choices) {
  for (const booth of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spot-booth';
    const donation = booth.id === DONATION.id;
    const icon = donation ? '💝' : booth.id === 'council-photo' ? '📸' : '🏪';
    button.innerHTML = `<span aria-hidden="true">${icon}</span>
      <span><b>${esc(booth.name)}</b><small>${donation ? '기부 방법 보기' : '상품·예약 보기'}</small></span>`;
    button.onclick = () => detail(booth);
    const item = document.createElement('li');
    item.className = 'spot-action';
    item.append(button);
    $('#detail-body .spot-events').append(item);
  }
  $('#detail').showModal();
}
async function councilBooth() {
  const s = await getCouncilSettings().then(r => r.data, () => null);
  return {
    id: 'council-food', ...COUNCIL_ROOM, name: '학생회 먹거리 부스', category: '학생회',
    description: [s?.description, !['학생회 부스', '학생회 먹거리 부스'].includes(s?.serviceName) && s?.serviceName, s?.waitingTeams ? `대기 ${s.waitingTeams}팀` : ''].filter(Boolean).join(' · '),
    products: (s?.menus || []).map(m => ({ name: [m.emoji, m.name].filter(Boolean).join(' '), price: m.price, description: m.description || '', soldOut: Boolean(m.paused) })),
    breakActive: Boolean(s?.pause), shortcutUrl: ''
  };
}
let rooms = [], booths = [], floor = 1;
// 이 계정이 관리할 수 있는 부스: 'all'(관리자) 또는 부스 id 집합.
let manageable = new Set();
const canManageBooth = id => manageable === 'all' || manageable.has(id);
// 부스 번호: 층 → rooms.json의 장소 순서 → 이름 순으로 1번부터 매긴다. 목록과 검색 결과에서 같은 번호를 쓴다.
const roomIndex = new Map(), numbers = new Map(), boothPlaces = new Set();
let orderedBooths = [];
function indexBooths() {
  roomIndex.clear();
  // 연결복도는 일반 부스 배정용 rooms.json에 없는 지도 전용 장소다.
  roomIndex.set(locationKey(DONATION), {name: DONATION.placeName, order: -1});
  numbers.clear();
  boothPlaces.clear();
  rooms.forEach((room, order) => {
    const key = room.floor + ':' + room.id;
    if (!roomIndex.has(key)) roomIndex.set(key, {name: room.name, order});
  });
  const order = booth => roomIndex.get(locationKey(booth))?.order ?? -1;
  orderedBooths = [...booths].sort((a, b) => a.floor - b.floor || order(a) - order(b) || String(a.name).localeCompare(String(b.name), 'ko'));
  orderedBooths.forEach((booth, i) => {
    numbers.set(booth.id, i + 1);
    boothPlaces.add(locationKey(booth));
  });
}
const SVG_NS = 'http://www.w3.org/2000/svg';
function addBoothBadge(node, number) {
  const shape = node.querySelector('rect, polygon, path'); if (!shape) return;
  let x, y;
  if (shape.tagName === 'rect') { x = Number(shape.getAttribute('x')); y = Number(shape.getAttribute('y')); }
  else { try { ({ x, y } = shape.getBBox()); } catch { return; } }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const badge = document.createElementNS(SVG_NS, 'g'); badge.setAttribute('class', 'booth-badge'); badge.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(SVG_NS, 'circle'); circle.setAttribute('cx', x + 7); circle.setAttribute('cy', y + 7); circle.setAttribute('r', 6);
  const text = document.createElementNS(SVG_NS, 'text'); text.setAttribute('x', x + 7); text.setAttribute('y', y + 7.2); text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central'); text.setAttribute('transform', `rotate(-90 ${x + 7} ${y + 7.2})`); text.textContent = number;
  badge.append(circle, text); node.append(badge);
}
// Existing math2 bookings remain associated with the merged math room.
const canonicalRoom = (id, level) => level === 5 && id === 'math2' ? 'math1' : id;
const roomName = booth => booth.placeName || roomIndex.get(locationKey(booth))?.name || booth.roomId;
function detail(b) {
  if (b.id === DONATION.id) {
    $('#detail-body').innerHTML = `<h2>${esc(b.name)}</h2><p>${b.floor}층 · ${esc(roomName(b))}</p><p>현장에서 일회용 QR로 기부할 수 있습니다.</p><a class="donation-map-link" href="../donation/">기부 방법 보기</a>`;
    $('#detail').showModal();
    return;
  }
  $('#detail-body').innerHTML = `<h2>${esc(b.name)}</h2><p>${b.floor ? esc(b.floor)+'층 · '+esc(roomName(b)) : '장소 미정'}</p><p>${esc(b.description)}</p><h3>상품</h3>${b.products?.length ? '<ul>' + b.products.map(p => `<li>${esc(p.name)}${p.soldOut ? " (재료 소진)" : ""} · ${Number(p.price).toLocaleString('ko-KR')}원 ${esc(p.description)}</li>`).join('') + '</ul>' : '<p>등록된 상품이 없습니다.</p>'}<button id="class-reserve" ${canReserve ? "" : "hidden"} ${b.breakActive ? "disabled" : ""}>이 부스 예약하기</button><p id="class-result" role="status"></p>${mode === 'map' || !b.floor ? '' : '<button type="button" id="detail-map">지도에서 위치 보기</button>'}`;
  $('#detail-map')?.addEventListener('click', () => { $('#detail').close(); showOnMap({ type: 'booth', booth: b, floor: b.floor, label: b.name }).catch(showError); });
  if (b.shortcutUrl) {
    const url = URL.canParse(b.shortcutUrl) ? new URL(b.shortcutUrl) : null;
    if (url?.protocol === 'https:' && !url.username && !url.password) {
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'detail-explore';
      link.textContent = '부스 살펴보기';
      link.setAttribute('aria-label', '부스 살펴보기 (새 탭에서 열기)');
      $('#detail-body').append(link);
    }
  }
  const booking = $('#class-reserve');
  booking.dataset.booth = b.id;
  booking.dataset.summary = b.breakActive ? '휴식 중' : '';
  booking.dataset.pause = '예약 가능 여부를 확인하고 있습니다.';
  syncDetailActions();
  booking.onclick = () => {
    if (booking.disabled || !canReserve) return;
    const target = new URL('../reservation/reserve.html', location.href);
    target.searchParams.set('booth', b.id);
    location.assign(target);
  };
  $('#detail').showModal();
  void withProgress('예약 가능 여부를 확인하고 있어요', refreshAvailability);
}
const detailDialog = $('#detail');
$('#close').onclick = () => detailDialog.close();
detailDialog.addEventListener('close', () => { availabilityRevision++; clearTimeout(detailTimer); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshAvailability(); });

// 배경과 팝업 안쪽 여백 모두 dialog가 클릭 대상으로 잡히므로 좌표로 구분한다.
function onDetailBackdrop(event) {
  if (event.target !== detailDialog) return false;
  const { left, right, top, bottom } = detailDialog.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}
let pressedBackdrop = false;
detailDialog.addEventListener('pointerdown', event => {
  pressedBackdrop = event.isPrimary && event.button === 0 && onDetailBackdrop(event);
});
detailDialog.addEventListener('pointercancel', () => { pressedBackdrop = false; });
detailDialog.addEventListener('click', event => {
  if (pressedBackdrop && onDetailBackdrop(event)) detailDialog.close();
  pressedBackdrop = false;
});

const floorPlans = new Map();
let renderedFloor, boothsReady = false;
function loadFloorPlan(level) {
  if (!floorPlans.has(level)) {
    const plan = fetch(`./maps/floor${level}.svg`).then(async response => {
      if (!response.ok) throw Error('지도를 불러오지 못했습니다.');
      return new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
    }).catch(error => { floorPlans.delete(level); throw error; });
    floorPlans.set(level, plan);
  }
  return floorPlans.get(level);
}
async function renderMap() {
  const level = floor;
  if (mode !== 'map' || renderedFloor === level) return;
  const template = await loadFloorPlan(level);
  if (mode !== 'map' || floor !== level || renderedFloor === level) return;
  const svg = template.cloneNode(true);
  const [minX, minY, width, height] = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
  if (![minX, minY, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw Error('지도 좌표를 읽지 못했습니다.');
  // Rotate the original drawing as one group; rotate labels back around their anchors.
  for (const text of svg.querySelectorAll('text[x][y]')) {
    const x = text.getAttribute('x'), y = text.getAttribute('y');
    text.setAttribute('transform', `rotate(-90 ${x} ${y})`);
  }
  const rotated = svg.ownerDocument.createElementNS(SVG_NS, 'g');
  rotated.setAttribute('transform', `translate(${minY + height} ${-minX}) rotate(90)`);
  for (const child of [...svg.children]) if (child.localName !== 'title') rotated.append(child);
  svg.append(rotated);
  svg.setAttribute('viewBox', `0 0 ${height} ${width}`);
  $('#map').replaceChildren(document.importNode(svg, true));
  setupZoom($('#map').querySelector('svg'));
  // Text is counter-rotated; its available horizontal width is the room's original height.
  for (const node of $('#map').querySelectorAll('.room, .facility')) {
    const rect = node.querySelector('rect'), texts = [...node.querySelectorAll(':scope > text')];
    if (!rect || !texts.length || typeof texts[0].getComputedTextLength !== 'function') continue;
    const w = Number(rect.getAttribute('width')), h = Number(rect.getAttribute('height'));
    const cx = Number(rect.getAttribute('x')) + w / 2, y = Number(rect.getAttribute('y')) + h / 2;
    const available = Math.max(1, h - 3);
    const longest = Math.max(1, ...texts.map(t => [...t.textContent.trim()].length));
    // 여러 줄이면 휴대폰 화면에서 위아래로 쌓이도록 그림의 x 방향으로 나눠 놓는다.
    const maxSize = Math.min((w - 3) / texts.length - (texts.length > 1 ? 2 : 0), available / longest);
    texts.forEach((text, i) => {
      const size = parseFloat(getComputedStyle(text).fontSize);
      const fit = Number.isFinite(size) && maxSize > 0 && size > maxSize ? maxSize : size;
      if (fit !== size) text.setAttribute('font-size', fit);
      const x = cx + (i - (texts.length - 1) / 2) * (fit + 2);
      text.setAttribute('x', x); text.setAttribute('y', y);
      text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central');
      text.setAttribute('transform', `rotate(-90 ${x} ${y})`);
      if (text.getComputedTextLength() > available) {
        text.setAttribute('textLength', available);
        text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      }
    });
  }
  renderedFloor = level;
  $('#floors').innerHTML = [4,3,2,1].map(n => `<button data-floor="${n}" aria-pressed="${n === floor}">${n}층</button>`).join('');
  if (boothsReady) renderMapBooths();
}
function renderMapBooths() {
  const garden = floor === GARDEN.floor && $('#map').querySelector('.plain.garden');
  if (garden) {
    const photo = booths.find(b => b.id === 'council-photo' && b.floor === floor && b.roomId === GARDEN.id);
    garden.classList.add('event-spot'); garden.dataset.room = GARDEN.id;
    garden.setAttribute('tabindex', '0'); garden.setAttribute('role', 'button'); garden.setAttribute('aria-label', [GARDEN.name, photo?.name, ...GARDEN.events.map(e => e.name)].filter(Boolean).join(', '));
    addBoothBadge(garden, (photo ? '📸' : '') + GARDEN.events.map(e => e.emoji).join(''));
    garden.querySelector('.booth-badge')?.setAttribute('class', 'booth-badge spot-badge');
    garden.addEventListener('click', gardenDetail); garden.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); gardenDetail(); } });
  }
  const byRoom = new Map();
  for (const b of booths) {
    if (b.floor !== floor) continue;
    const id = canonicalRoom(b.roomId, b.floor);
    if (!byRoom.has(id)) byRoom.set(id, []);
    byRoom.get(id).push(b);
  }
  for (const node of $('#map').querySelectorAll('[data-room]:not(.event-spot)')) {
    const choices = byRoom.get(node.getAttribute('data-room')) || [];
    if (choices.length) node.dataset.booth = choices[0].id;
    node.setAttribute('tabindex','0'); node.setAttribute('role','button'); node.setAttribute('aria-label', choices.length ? choices.map(b => b.name).join(', ') + ' 부스' : node.getAttribute('data-name') + ' 장소');
    const open = () => {
      if (choices.length === 0) { $('#detail-body').innerHTML = `<h2>${esc(node.getAttribute('data-name'))}</h2><p>${floor}층</p><p>이 위치에 공개된 부스 정보가 없습니다.</p>`; $('#detail').showModal(); return; }
      if (choices.length === 1) return detail(choices[0]);
      if (choices.some(b => b.id === DONATION.id)) {
        $('#detail-body').innerHTML = `<h2>${esc(DONATION.placeName)}</h2><p>2층 · 학생회 부스 선택</p><ul class="spot-events"></ul>`;
        return showSpotBooths(choices);
      }
      $('#detail-body').innerHTML = `<h2>${esc(node.getAttribute('data-name'))} 부스 선택</h2>` + choices.map(b => `<p><button type="button" data-choice="${esc(b.id)}">${esc(b.name)}</button></p>`).join('');
      for (const button of $('#detail-body').querySelectorAll('[data-choice]')) {
        button.onclick = () => detail(choices.find(b => b.id === button.dataset.choice));
      }
      $('#detail').showModal();
    };
    node.addEventListener('click', open); node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }
  renderFloorBooths();
}
// 지도 아래에 이 층 부스를 번호 순으로 보여 준다.
function renderFloorBooths() {
  const list = orderedBooths.filter(b => b.floor === floor);
  $('#booth-sheet-title').innerHTML = `${floor}층 부스 <span>${list.length}곳</span>`;
  $('#floor-booths').innerHTML = list.length
    ? `<ul class="booth-list">${list.map(b => boothRow(b, numbers.get(b.id), [roomName(b), b.category].filter(Boolean).join(' · '))).join('')}</ul>`
    : '<p class="floor-booths__empty">이 층에는 공개된 부스가 없습니다.</p>';
}
// 목록에서 부스를 고르면 목록을 닫고 지도에서 그 위치를 보여 준다.
$('#floor-booths').onclick = e => {
  const id = e.target.closest?.('[data-id]')?.dataset.id; const booth = id && booths.find(b => b.id === id);
  if (booth) { closeSheet(); showOnMap({ type: 'booth', booth, floor: booth.floor, label: booth.name }).catch(showError); }
};
$('#floors').onclick = e => { if (e.target.dataset.floor) { floor = Number(e.target.dataset.floor); hidePick(); renderMap().catch(showError); } };
const locationKey = booth => booth.floor + ':' + canonicalRoom(booth.roomId, booth.floor);

// ── 검색어 맞추기 ──
// 띄어쓰기·대소문자를 무시하고, 초성만 쳐도(ㄸㅂㅇ → 떡볶이) 찾는다.
const normalize = value => String(value ?? '').toLowerCase().replace(/\s+/g, '');
const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const initials = text => [...text].map(c => { const k = c.charCodeAt(0) - 0xAC00; return k >= 0 && k < 11172 ? CHOSEONG[Math.floor(k / 588)] : c; }).join('');
const forms = (value, q) => { const v = normalize(value); return /^[ㄱ-ㅎ]+$/.test(q) ? [v, initials(v)] : [v]; };
const has = (value, q) => forms(value, q).some(v => v.includes(q));
const startsWith = (value, q) => forms(value, q).some(v => v.startsWith(q));
// 부스 하나가 검색어(normalize된 값)에 맞는지: 이름·분류·장소·메뉴 이름을 본다.
function matchBooth(b, q) {
  const name = has(b.name, q) || (b.id === 'council-photo' && ['포토부스', '사진부스'].some(alias => has(alias, q)));
  const menu = (b.products || []).find(p => has(p.name, q));
  const other = [b.category, roomName(b)].some(field => has(field, q));
  return { any: name || Boolean(menu) || other, name, menu, score: startsWith(b.name, q) ? 0 : name ? 1 : 2 };
}

// ── 전체 목록(표 보기) ──
// 검색창 + 층 칩 + 조건 칩(운영 중만·분류)으로 좁히고, 층별로 묶어 보여 준다.
const filter = { q: '', floor: 0, open: false, category: '' };
let categories = [];
const chip = (attrs, label, pressed) => `<button type="button" class="chip" ${attrs} aria-pressed="${pressed}">${label}</button>`;
function renderListTools() {
  $('#list-floors').innerHTML = [0, 1, 2, 3, 4].map(n => chip(`data-floor="${n}"`, n ? n + '층' : '전체 층', filter.floor === n)).join('');
  $('#list-extra').innerHTML = chip('data-open', '운영 중만', filter.open)
    + (categories.length ? '<span class="chip-row__sep" aria-hidden="true"></span>' + categories.map(name => chip(`data-category="${esc(name)}"`, esc(name), filter.category === name)).join('') : '');
}
function boothRow(b, number, meta) {
  return `<li><button type="button" class="booth-row" data-id="${esc(b.id)}"><span class="booth-no">${number}</span><span class="booth-row__main"><span class="booth-row__name">${esc(b.name)}</span><span class="booth-row__meta">${esc(meta)}</span></span>${b.breakActive ? '<span class="booth-row__break">휴식 중</span>' : ''}<span class="booth-row__more" aria-hidden="true">›</span></button></li>`;
}
function renderList() {
  renderListTools();
  const q = normalize(filter.q);
  const shown = [];
  for (const b of orderedBooths) {
    if (filter.floor && b.floor !== filter.floor) continue;
    if (filter.open && b.breakActive) continue;
    if (filter.category && (b.category || '') !== filter.category) continue;
    const hit = q ? matchBooth(b, q) : null;
    if (hit && !hit.any) continue;
    shown.push({ b, menu: hit && !hit.name ? hit.menu : null });
  }
  const active = Boolean(q || filter.floor || filter.open || filter.category);
  $('#filter-status').innerHTML = active ? `<b>${shown.length}곳</b> 찾음 <span>· 전체 ${booths.length}곳</span>` : `전체 부스 <b>${booths.length}곳</b>`;
  $('#clear-filters').hidden = !active;
  if (!shown.length) { $('#list').innerHTML = `<p class="list-empty">${booths.length ? '조건에 맞는 부스가 없어요.' : '공개된 부스가 아직 없어요.'}</p>`; return; }
  const groups = new Map();
  for (const item of shown) {
    if (!groups.has(item.b.floor)) groups.set(item.b.floor, []);
    groups.get(item.b.floor).push(item);
  }
  $('#list').innerHTML = [...groups].map(([level, items]) => `<h2 class="list-floor">${level ? level+'층' : '장소 미정'} <span>${items.length}곳</span></h2><ul class="booth-list">${items.map(({ b, menu }) =>
    boothRow(b, numbers.get(b.id), [roomName(b), b.category, menu && '메뉴 ' + menu.name].filter(Boolean).join(' · '))).join('')}</ul>`).join('');
}
$('#list').onclick = e => { const id = e.target.closest?.('[data-id]')?.dataset.id; const booth = id && booths.find(b => b.id === id); if (booth) detail(booth); };
$('#list-search').addEventListener('input', e => { filter.q = e.target.value; renderList(); });
$('#list-search').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
$('#list-floors').onclick = e => { const n = e.target.closest?.('[data-floor]')?.dataset.floor; if (n !== undefined) { filter.floor = Number(n); renderList(); } };
$('#list-extra').onclick = e => {
  const button = e.target.closest?.('button'); if (!button) return;
  if (button.hasAttribute('data-open')) filter.open = !filter.open;
  else if (button.dataset.category !== undefined) filter.category = filter.category === button.dataset.category ? '' : button.dataset.category;
  renderList();
};
$('#clear-filters').onclick = () => { Object.assign(filter, { q: '', floor: 0, open: false, category: '' }); $('#list-search').value = ''; renderList(); };

// ── 보기 전환: 지도(화면 전체) · 전체 목록 · 부스 관리 ──
// 목록으로 갈 때 브라우저 기록에 한 칸을 쌓는다. 그래서 왼쪽 아래 뒤로가기 버튼과 휴대폰 뒤로 가기가 지도로 돌아온다.
let mode = 'map';
function setMode(next) {
  if (next === mode) return;
  mode = next;
  document.body.classList.toggle('map-mode', next === 'map');
  $('#map-view').hidden = next !== 'map';
  $('#list-view').hidden = next !== 'list';
  closeFab(); closeSheet();
  if (next === 'list') {
    if (boothsReady) renderList();
    window.scrollTo(0, 0);
  } else {
    if (!view.padded) fitBase();
    renderMap().catch(showError);
  }
}
function openMode(next) {
  if (next === mode) return;
  if (mode === 'map') history.pushState({ festivalMode: next }, '');
  else history.replaceState({ festivalMode: next }, '');
  setMode(next);
}
// 지도는 바로 보여 주고(위치 확대에 화면 크기가 필요하다), 쌓아 둔 기록 한 칸은 뒤로 돌린다.
function backToMap() {
  if (mode === 'map') return;
  const pushed = Boolean(history.state?.festivalMode);
  setMode('map');
  if (pushed) history.back();
}
window.addEventListener('popstate', e => {
  const next = e.state?.festivalMode;
  setMode(next === 'list' ? 'list' : 'map');
});

// ── 지도 확대·이동 ──
// SVG의 viewBox를 바꿔 확대·이동한다. 한 손가락은 끌어서 이동, 두 손가락은 벌려서 확대, 마우스는 휠로 확대.
const MAX_ZOOM = 6;
// '전체' 보기보다 더 작게(도면 둘레에 여백이 보이게) 줄일 수 있는 한도.
const MIN_ZOOM = 0.5;
const view = { base: null, x: 0, y: 0, w: 0, h: 0 };
let svgEl = null;
let drawing = null;
function setupZoom(svg) {
  svgEl = svg;
  const [x, y, w, h] = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
  drawing = { x, y, w, h };
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  fitBase();
}
// 지도는 화면 전체에 깔고 검색창·층 버튼은 그 위에 띄운다.
// 1층 오른쪽 아래의 동아리실과 스터디 복성이 메뉴 버튼에 가리지 않도록 한다.
function fitBase() {
  if (!svgEl || !drawing) return;
  const box = svgEl.getBoundingClientRect(), top = $('.map-top').getBoundingClientRect().bottom - box.top + 8;
  const bottom = floor === 1 ? Math.max(0, box.bottom - $('#map-fab').getBoundingClientRect().top + 8) : 0;
  const available = box.height - top - bottom;
  const scale = available > 0 ? drawing.h / available : 0;
  view.base = { ...drawing, y: drawing.y - top * scale, h: drawing.h + (top + bottom) * scale };
  view.padded = box.height > 0;
  resetView();
}
window.addEventListener('resize', () => { if (mode === 'map') fitBase(); });
function clampView() {
  const b = view.base;
  view.w = Math.min(b.w / MIN_ZOOM, Math.max(b.w / MAX_ZOOM, view.w));
  view.h = view.w * b.h / b.w;
  // 지도 중심이 도면 밖으로 나가지 않게 한다.
  const cx = Math.min(b.x + b.w, Math.max(b.x, view.x + view.w / 2));
  const cy = Math.min(b.y + b.h, Math.max(b.y, view.y + view.h / 2));
  view.x = cx - view.w / 2; view.y = cy - view.h / 2;
}
function applyView() {
  if (!svgEl) return;
  svgEl.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  updateZoomButtons();
}
function updateZoomButtons() {
  if (!view.base) return;
  const zoom = view.base.w / view.w;
  $('#zoom-in').disabled = zoom >= MAX_ZOOM - 0.01;
  $('#zoom-out').disabled = zoom <= MIN_ZOOM + 0.01;
  $('#zoom-reset').disabled = Math.abs(zoom - 1) < 0.01 && Math.abs(view.x - view.base.x) < 0.5 && Math.abs(view.y - view.base.y) < 0.5;
}
const toSvg = (clientX, clientY) => new DOMPoint(clientX, clientY).matrixTransform(svgEl.getScreenCTM().inverse());
function zoomAt(px, py, factor) {
  const b = view.base;
  const w = Math.min(b.w / MIN_ZOOM, Math.max(b.w / MAX_ZOOM, view.w / factor));
  const k = view.w / w;
  view.x = px - (px - view.x) / k; view.y = py - (py - view.y) / k;
  view.w = w; view.h = w * b.h / b.w;
  clampView(); applyView();
}
function zoomCenter(factor) {
  if (!svgEl) return;
  zoomAt(view.x + view.w / 2, view.y + view.h / 2, factor);
}
function resetView() {
  if (!view.base) return;
  Object.assign(view, view.base); applyView();
}
$('#zoom-in').onclick = () => zoomCenter(1.6);
$('#zoom-out').onclick = () => zoomCenter(1 / 1.6);
$('#zoom-reset').onclick = resetView;
const mapBox = $('#map');
const pointers = new Map();
let dragDistance = 0;
mapBox.addEventListener('pointerdown', e => {
  if (!svgEl || e.button > 0) return;
  if (pointers.size === 0) dragDistance = 0;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});
window.addEventListener('pointermove', e => {
  const prev = pointers.get(e.pointerId);
  if (!prev || !svgEl) return;
  const now = { x: e.clientX, y: e.clientY };
  if (pointers.size === 1) {
    const dx = now.x - prev.x, dy = now.y - prev.y;
    dragDistance += Math.abs(dx) + Math.abs(dy);
    const ctm = svgEl.getScreenCTM();
    view.x -= dx / ctm.a; view.y -= dy / ctm.d;
    clampView(); applyView();
  } else if (pointers.size === 2) {
    const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
    const before = Math.hypot(prev.x - other.x, prev.y - other.y);
    const after = Math.hypot(now.x - other.x, now.y - other.y);
    const mid0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
    const mid1 = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
    dragDistance += 100;
    if (before > 0) { const p = toSvg(mid1.x, mid1.y); zoomAt(p.x, p.y, after / before); }
    const ctm = svgEl.getScreenCTM();
    view.x -= (mid1.x - mid0.x) / ctm.a; view.y -= (mid1.y - mid0.y) / ctm.d;
    clampView(); applyView();
  }
  pointers.set(e.pointerId, now);
});
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, e => pointers.delete(e.pointerId));
// 끌어서 이동한 뒤 손을 뗄 때는 부스가 눌리지 않게 한다.
mapBox.addEventListener('click', e => { if (dragDistance > 8) { e.stopPropagation(); e.preventDefault(); } dragDistance = 0; }, true);
mapBox.addEventListener('wheel', e => {
  if (!svgEl) return;
  e.preventDefault();
  const p = toSvg(e.clientX, e.clientY);
  zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.002));
}, { passive: false });
// 찾은 장소를 화면 가운데로 확대하고 노란 테두리로 깜빡인다.
function focusNode(node) {
  $('#map').querySelectorAll('.is-found').forEach(item => item.classList.remove('is-found'));
  resetView();
  const r = node.getBoundingClientRect();
  const a = toSvg(r.left, r.top), c = toSvg(r.right, r.bottom);
  const cx = (a.x + c.x) / 2, cy = (a.y + c.y) / 2;
  const size = Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y));
  const b = view.base;
  const zoom = Math.min(3, Math.max(2, b.w / (size * 3)));
  view.w = b.w / zoom; view.h = view.w * b.h / b.w;
  view.x = cx - view.w / 2; view.y = cy - view.h / 2;
  clampView(); applyView();
  node.classList.add('is-found');
}

// ── 지도 위 검색 ──
// 부스 이름·분류·장소·메뉴 이름으로 찾고, 고르면 그 층으로 가서 위치를 확대해 보여 준다.
function searchMap(query) {
  const q = normalize(query);
  if (!q) return [];
  const hits = [];
  for (const b of booths) {
    const hit = matchBooth(b, q);
    if (!hit.any) continue;
    hits.push({ type: 'booth', booth: b, number: numbers.get(b.id), floor: b.floor, label: b.name,
      meta: `${b.floor ? b.floor+'층 '+roomName(b) : '장소 미정'}${hit.menu && !hit.name ? ' · 메뉴 ' + hit.menu.name : b.category ? ' · ' + b.category : ''}`,
      score: hit.score });
  }
  const seen = new Set();
  for (const r of rooms) {
    const key = r.floor + ':' + r.name;
    if (!has(r.name, q) || boothPlaces.has(r.floor + ':' + r.id) || seen.has(key)) continue;
    seen.add(key);
    hits.push({ type: 'place', room: r, floor: r.floor, label: r.name, meta: `${r.floor}층 · 학교 공간`, score: 3 });
  }
  if ([GARDEN.name, ...GARDEN.keywords, ...GARDEN.events.map(e => e.name)].some(word => has(word, q))) {
    hits.push({ type: 'spot', room: GARDEN, floor: GARDEN.floor, label: GARDEN.name, meta: '1층 · ' + GARDEN.events.map(e => e.name).join(' · '), score: 1 });
  }
  return hits.sort((a, b) => a.score - b.score || a.floor - b.floor);
}
let searchHits = [];
function renderSearch() {
  const input = $('#map-search'), list = $('#map-search-results');
  const all = searchMap(input.value), boothCount = all.filter(hit => hit.type === 'booth').length;
  searchHits = all.slice(0, 8);
  const open = Boolean(input.value.trim());
  list.hidden = !open;
  input.setAttribute('aria-expanded', String(open));
  list.innerHTML = searchHits.length
    ? searchHits.map((hit, i) => `<li role="option"><button type="button" data-hit="${i}">${hit.type === 'booth' ? `<span class="booth-no">${hit.number}</span>` : '<span class="place-dot" aria-hidden="true"></span>'}<span class="map-search__text"><b>${esc(hit.label)}</b><small>${esc(hit.meta)}</small></span></button></li>`).join('')
    : '<li class="map-search__empty">찾는 부스나 장소가 없어요.</li>';
  // 부스가 여럿 걸리면 같은 검색어로 전체 목록을 열 수 있게 한다.
  if (boothCount > 1) list.insertAdjacentHTML('beforeend', `<li class="map-search__all"><button type="button" data-all>부스 ${boothCount}곳 목록으로 보기 ›</button></li>`);
}
async function chooseHit(hit) {
  $('#map-search-results').hidden = true;
  $('#map-search').setAttribute('aria-expanded', 'false');
  $('#map-search').value = hit.label;
  $('#map-search').blur();
  await showOnMap(hit);
}
async function showOnMap(hit) {
  if (hit.type==='booth' && !hit.floor) { detail(hit.booth); return; }
  floor = hit.floor;
  backToMap();
  await renderMap();
  if (mode !== 'map' || floor !== hit.floor) return;
  const roomId = hit.type === 'booth' ? canonicalRoom(hit.booth.roomId, hit.booth.floor) : hit.room.id;
  const node = $('#map').querySelector(`[data-room="${CSS.escape(roomId)}"]`);
  if (node) focusNode(node);
  showPick(hit);
}
function showPick(hit) {
  const pick = $('#map-pick');
  pick.innerHTML = `<span class="map-pick__text"><b>${esc(hit.label)}</b><small>${esc(hit.type === 'booth' ? `${hit.booth.floor}층 ${roomName(hit.booth)}${hit.booth.breakActive ? ' · 휴식 중' : ''}` : hit.meta)}</small></span>${hit.type === 'booth' || hit.type === 'spot' ? '<button type="button" id="pick-detail">자세히</button>' : ''}<button type="button" id="pick-close" class="map-pick__close" aria-label="닫기">✕</button>`;
  pick.hidden = false;
  if (hit.type === 'booth') $('#pick-detail').onclick = () => detail(hit.booth);
  if (hit.type === 'spot') $('#pick-detail').onclick = gardenDetail;
  $('#pick-close').onclick = hidePick;
}
function hidePick() {
  $('#map-pick').hidden = true;
  $('#map')?.querySelectorAll('.is-found').forEach(item => item.classList.remove('is-found'));
}
$('#map-search').addEventListener('input', renderSearch);
$('#map-search').addEventListener('focus', () => { if ($('#map-search').value.trim()) renderSearch(); });
$('#map-search').addEventListener('keydown', e => {
  if (e.key === 'Enter' && searchHits[0]) { e.preventDefault(); chooseHit(searchHits[0]).catch(showError); }
  if (e.key === 'Escape') { $('#map-search').value = ''; renderSearch(); }
});
$('#map-search-results').addEventListener('click', e => {
  if (e.target.closest?.('[data-all]')) {
    filter.q = $('#list-search').value = $('#map-search').value.trim();
    Object.assign(filter, { floor: 0, open: false, category: '' });
    $('#map-search-results').hidden = true; $('#map-search').setAttribute('aria-expanded', 'false');
    openMode('list'); return;
  }
  const index = e.target.closest?.('[data-hit]')?.dataset.hit;
  if (index !== undefined) chooseHit(searchHits[Number(index)]).catch(showError);
});
document.addEventListener('click', e => {
  if (!e.target.closest?.('.map-search')) { $('#map-search-results').hidden = true; $('#map-search').setAttribute('aria-expanded', 'false'); }
});

// ── 오른쪽 아래 동그라미 메뉴 ──
// 누르면 버튼 둘레로 하위 버튼(이 층 부스·전체 목록·부스 관리)이 펼쳐진다.
const fabItems = $('#map-fab-items'), fabToggle = $('#map-fab-toggle');
function openFab() {
  fabItems.hidden = false; fabItems.inert = false;
  requestAnimationFrame(() => $('#map-fab').classList.add('is-open'));
  fabToggle.setAttribute('aria-expanded', 'true'); $('.map-fab__text').textContent = '닫기';
}
function closeFab() {
  if (!$('#map-fab').classList.contains('is-open')) return;
  $('#map-fab').classList.remove('is-open'); fabItems.inert = true;
  fabToggle.setAttribute('aria-expanded', 'false'); $('.map-fab__text').textContent = '메뉴';
}
fabToggle.onclick = () => $('#map-fab').classList.contains('is-open') ? closeFab() : openFab();
fabItems.onclick = e => {
  const action = e.target.closest?.('[data-fab]')?.dataset.fab;
  if (!action) return;
  closeFab();
  if (action === 'floor') openSheet();
  else if (action === 'list') openMode('list');
};
// ── 이 층 부스 목록(아래에서 올라오는 시트) ──
function openSheet() { hidePick(); $('#booth-sheet').hidden = false; $('#booth-sheet-close').focus(); }
function closeSheet() { $('#booth-sheet').hidden = true; }
$('#booth-sheet-close').onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeFab(); closeSheet(); } });
document.addEventListener('click', e => { if (!e.target.closest?.('#map-fab')) closeFab(); });

function showError(error) { $('#message').textContent = error.message || '정보를 불러오지 못했습니다.'; }
async function loadBoothData() {
  const [roomData, [data, council]] = await Promise.all([
    fetch('./maps/rooms.json').then(response => {
      if (!response.ok) throw Error('장소 목록을 불러오지 못했습니다.');
      return response.json();
    }),
    ensureAppCheck().then(() => Promise.all([listBooths().then(r => r.data), councilBooth()])),
  ]);
  if (!Array.isArray(roomData)) throw Error('장소 목록을 읽지 못했습니다.');
  rooms = roomData;
  const name = typeof data.festivalName === 'string' && data.festivalName.trim() ? data.festivalName.trim() : '복성페이';
  if ($('#site-name')) $('#site-name').textContent = name;
  document.title = `부스 지도 · ${name}`;
  categories = (data.categories || []).filter(name => typeof name === 'string' && name);
  booths = [...(data.booths || []).filter(b => b.id !== DONATION.id), DONATION];
  if (!booths.some(b => b.id === 'council-food')) booths.push(council);
  indexBooths();
}
function finishBoothLoad() {
  boothsReady = true;
  if (renderedFloor === floor) renderMapBooths();
  else renderedFloor = undefined;
  if (mode === 'list') renderList();
}
// ?booth=부스id로 열면 그 부스 위치를 바로 보여 준다.
function focusBoothFromUrl() {
  const id = new URLSearchParams(location.search).get('booth');
  const booth = id && booths.find(b => b.id === id);
  if (booth) showOnMap({ type: 'booth', booth, floor: booth.floor, label: booth.name }).catch(showError);
}
let authRevision = 0, manageRevision = 0, availabilityRevision = 0, sitePause = '';
let stopBankProfile, stopSite;
let canReserve = false;

function updateBankShortcuts(profile, config) {
  renderShortcuts($('.festival-shortcuts'), profile, config);
  // 상세 팝업의 예약 가능 여부는 QR 결제 바로가기의 표시 여부와 독립적이다.
  canReserve = profile?.status === 'active' && !profile.systemMerchant && !profile.boothSession &&
    ['member', 'teacher', 'booth_rep', 'admin1', 'support','council','admin2', 'admin3'].includes(profile.role);
  sitePause = config?.systemOpen === false ? '사이트 운영이 중지됐습니다.'
    : config?.reservationsEnabled === false || config?.paymentsEnabled === false ? '온라인 예약이 중지됐습니다.' : '';
  availabilityRevision++;
  const button = $('#class-reserve');
  if (button && (!canReserve || sitePause)) button.dataset.pause = '예약 가능 여부를 확인하고 있습니다.';
  syncDetailActions();
  void refreshAvailability();
}

// The same dialog is reused for room choices and event details.
function syncDetailActions() {
  const booking = $('#class-reserve');
  if (!booking) return;
  const id = booking.dataset.booth;
  booking.hidden = !canReserve;
  const reason = sitePause || booking.dataset.pause;
  booking.disabled = !canReserve || Boolean(reason);
  $('#class-result').textContent = canReserve ? reason || '' : booking.dataset.summary;
  const existing = $('#detail-body .detail-manage');
  if (!canManageBooth(id)) existing?.remove();
  else if (!existing) {
    const link = document.createElement('a');
    link.className = 'detail-manage';
    link.href = new URL(`../booth-management.html?booth=${encodeURIComponent(id)}`, location.href).href;
    link.textContent = '이 부스 관리하기 ›';
    $('#detail-body').append(link);
  }
}

let detailTimer;
async function refreshAvailability() {
  clearTimeout(detailTimer);
  const button = $('#class-reserve');
  if (!button || !$('#detail').open || !canReserve || sitePause || document.hidden) return;
  const revision = ++availabilityRevision;
  try {
    const boothId = button.dataset.booth;
    const {data} = boothId === 'council-food' ? await getCouncilSettings()
      : await httpsCallable(functions,'festivalDesk')({action:'catalog',boothId});
    if (revision !== availabilityRevision || !button.isConnected) return;
    button.dataset.pause = data.awaitingProducts ? '관리자가 예약 상품과 가격을 등록하면 접수를 시작합니다.' : !data.acceptingNow ? '현재 예약 접수 시간이 아니거나 운영이 중지됐습니다.'
      : !data.menus?.some(menu=>!menu.paused) ? '지금 예약할 수 있는 상품이 없습니다.' : '';
  } catch {
    if (revision !== availabilityRevision || !button.isConnected) return;
    button.dataset.pause = '예약 상태를 확인하지 못했습니다. 잠시 후 다시 확인합니다.';
  }
  syncDetailActions();
  detailTimer = setTimeout(refreshAvailability,30000);
}

onAuthStateChanged(auth, async user => {
  if (user?.emailVerified === false) return location.replace('../index.html');
  const revision = ++authRevision;
  stopBankProfile?.();
  stopSite?.();
  manageable = new Set();
  manageRevision++;
  updateBankShortcuts(null);
  if (!user) return;
  const token = await user.getIdTokenResult().catch(() => null);
  if (!token || revision !== authRevision) return;
  const db = getFirestore();
  let profile, config;
  const render = () => updateBankShortcuts(config ? profile : null, config);
  stopSite = onSnapshot(doc(db, 'info', 'site'), {includeMetadataChanges:true}, snapshot => {
    if (revision !== authRevision || snapshot.metadata.fromCache) return;
    config = {systemOpen: true, ...snapshot.data()};
    render();
  }, () => {
    if (revision !== authRevision) return;
    config = null;
    render();
  });
  stopBankProfile = profileAccess(db, user.uid, {doc,onSnapshot}).watch(snapshot => {
    if (revision !== authRevision || snapshot.metadata.fromCache) return;
    const data = snapshot.data();
    if (data?.status === 'suspended') return location.replace('../suspended.html');
    profile = shortcutProfile(data, token.claims.auth_time);
    manageable = new Set();
    const current = ++manageRevision;
    render();
    updateManageable(profile, current).then(syncDetailActions).catch(syncDetailActions);
  }, () => {
    if (revision !== authRevision) return;
    profile = null;
    manageRevision++;
    manageable = new Set();
    render();
  });
});
// 관리자는 모든 부스, 부스 관리자는 배정된 부스, 현장 관리자는 근무 부스에 '이 부스 관리하기'를 보여 준다.
async function updateManageable(profile, revision) {
  const role = profile?.role === 'class_rep' ? 'booth_rep' : profile?.role;
  if (profile?.status !== 'active') { manageable = new Set(); return; }
  if (role === 'admin1') { manageable = 'all'; return; }
  if (['support','council','admin2','admin3','field_admin'].includes(role)) { manageable = new Set(['council-food','council-photo','council-keyring']); return; }
  if (role !== 'booth_rep') { manageable = new Set(); return; }
  await ensureAppCheck();
  const { data } = await listDeskChoices();
  if (revision === manageRevision) manageable = new Set((data.booths || []).map(b => b.id));
}
if (history.state?.festivalMode === 'list' || new URLSearchParams(location.search).get('view') === 'list') setMode('list'); else if (history.state?.festivalMode) history.replaceState(null, '');
try {
  await withProgress('부스 지도를 불러오고 있어요', async () => {
    await Promise.all([renderMap(), loadBoothData().finally(finishBoothLoad)]);
  });
  focusBoothFromUrl();
} catch(error) { showError(error); }

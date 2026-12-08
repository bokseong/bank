import {createBoothForm, fillBoothForm, boothValues} from './booth-editor.js';
import { functions, ensureAppCheck } from '../reservation/js/firebase.js?v=20261117-1';
import { auth } from '../reservation/js/firebase-staff.js?v=20261117-1';
import { getFirestore, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
createBoothForm($('#booth-editor'));
const listBooths = httpsCallable(functions, 'listFestivalBooths');
const listManaged = httpsCallable(functions, 'listManagedFestivalBooths');
const saveBooth = httpsCallable(functions, 'saveFestivalBooth', { limitedUseAppCheckTokens: true });
let rooms = [], booths = [], managed = [], isAdmin = false, floor = 1;
// 부스 번호: 층 → rooms.json의 장소 순서 → 이름 순으로 1번부터 매긴다. 지도 배지와 표에서 같은 번호를 쓴다.
const boothNumbers = () => {
  const order = booth => rooms.findIndex(r => r.id === canonicalRoom(booth.roomId, booth.floor) && r.floor === booth.floor);
  const sorted = [...booths].sort((a, b) => a.floor - b.floor || order(a) - order(b) || String(a.name).localeCompare(String(b.name), 'ko'));
  return new Map(sorted.map((b, i) => [b.id, i + 1]));
};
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
const roomName = booth => rooms.find(r => r.id === canonicalRoom(booth.roomId, booth.floor) && r.floor === booth.floor)?.name || booth.roomId;
function detail(b) {
  $('#detail-body').innerHTML = `<h2>${esc(b.name)}</h2><p>${esc(b.floor)}층 · ${esc(roomName(b))}</p><p>${esc(b.description)}</p><h3>상품</h3>${b.products?.length ? '<ul>' + b.products.map(p => `<li>${esc(p.name)}${p.soldOut ? " (재료 소진)" : ""} · ${Number(p.price).toLocaleString('ko-KR')}원 ${esc(p.description)}</li>`).join('') + '</ul>' : '<p>등록된 상품이 없습니다.</p>'}<p>${b.breakActive ? '휴식 중' : '운영 정보 확인'}</p><button id="class-reserve" ${canReserve ? "" : "hidden"} ${b.breakActive ? "disabled" : ""}>이 부스 예약하기</button><p id="class-result" role="status"></p>`;
  if (b.shortcutUrl) {
    const url = URL.canParse(b.shortcutUrl) ? new URL(b.shortcutUrl) : null;
    if (url?.protocol === 'https:' && !url.username && !url.password) {
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '부스 바로가기 ↗';
      const paragraph = document.createElement('p');
      paragraph.append(link);
      $('#detail-body').append(paragraph);
    }
  }
  const bookingId = crypto.randomUUID();
  $('#class-reserve').onclick = async event => {
    const button = event.currentTarget, result = $('#class-result');
    button.disabled = true;
    try {
      const response = await httpsCallable(functions,'festivalDesk')({action:'reserve',boothId:b.id,operationId:bookingId});
      result.textContent = '예약 번호 ' + response.data.number + '번';
    } catch(error) { result.textContent = error.message; button.disabled = false; }
  };
  $('#detail').showModal();
}
$('#close').onclick = () => $('#detail').close();
async function renderMap() {
  const response = await fetch(`./maps/floor${floor}.svg`); if (!response.ok) throw Error('지도를 불러오지 못했습니다.');
  const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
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
    const rect = node.querySelector('rect'), text = node.querySelector('text');
    if (!rect || !text || typeof text.getComputedTextLength !== 'function') continue;
    const x = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2;
    const y = Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2;
    text.setAttribute('x', x); text.setAttribute('y', y);
    text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('transform', `rotate(-90 ${x} ${y})`);
    const available = Math.max(1, Number(rect.getAttribute('height')) - 3);
    const size = parseFloat(getComputedStyle(text).fontSize);
    const maxSize = Math.min(Number(rect.getAttribute('width')) - 3, available / Math.max(1, [...text.textContent.trim()].length));
    if (Number.isFinite(size) && maxSize > 0 && size > maxSize) text.setAttribute('font-size', maxSize);
    if (text.getComputedTextLength() > available) {
      text.setAttribute('textLength', available);
      text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }
  const byRoom = new Map(), numbers = boothNumbers();
  for (const b of booths.filter(item => item.floor === floor)) { const id = canonicalRoom(b.roomId, b.floor); byRoom.set(id, [...(byRoom.get(id) || []), b]); }
  for (const node of $('#map').querySelectorAll('[data-room]')) {
    const choices = byRoom.get(node.getAttribute('data-room')) || [];
    if (choices.length) { node.dataset.booth = choices[0].id; addBoothBadge(node, choices.map(b => numbers.get(b.id)).join('·')); }
    node.setAttribute('tabindex','0'); node.setAttribute('role','button'); node.setAttribute('aria-label', choices.length ? choices.map(b => b.name).join(', ') + ' 부스' : node.getAttribute('data-name') + ' 장소');
    const open = () => {
      if (choices.length === 0) { $('#detail-body').innerHTML = `<h2>${esc(node.getAttribute('data-name'))}</h2><p>${floor}층</p><p>이 위치에 공개된 부스 정보가 없습니다.</p>`; $('#detail').showModal(); return; }
      if (choices.length === 1) return detail(choices[0]);
      $('#detail-body').innerHTML = '<h2>이 위치의 부스</h2>' + choices.map(b => `<p><button data-choice="${esc(b.id)}">${esc(b.name)}</button></p>`).join('');
      $('#detail-body').onclick = event => { const selected = choices.find(b => b.id === event.target.dataset.choice); if (selected) { $('#detail').close(); detail(selected); } };
      $('#detail').showModal();
    };
    node.addEventListener('click', open); node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }
  renderFloorBooths(numbers);
  $('#floors').innerHTML = [1,2,3,4,5].map(n => `<button data-floor="${n}" aria-pressed="${n === floor}">${n}층</button>`).join('');
}
// 지도 아래에 이 층 부스를 번호 순으로 보여 준다. 지도의 번호 배지와 같은 번호다.
function renderFloorBooths(numbers) {
  const list = booths.filter(b => b.floor === floor).sort((a, b) => numbers.get(a.id) - numbers.get(b.id));
  $('#booth-sheet-title').innerHTML = `${floor}층 부스 <span>${list.length}곳</span>`;
  $('#floor-booths').innerHTML = list.length
    ? `<ul class="booth-list">${list.map(b => `<li><button type="button" class="booth-row" data-id="${esc(b.id)}"><span class="booth-row__main"><span class="booth-row__name"><span class="booth-no">${numbers.get(b.id)}</span>${esc(b.name)}</span><span class="booth-row__meta">${esc(roomName(b))}${b.category ? ' · ' + esc(b.category) : ''}</span></span>${b.breakActive ? '<span class="booth-row__break">휴식 중</span>' : ''}<span class="booth-row__more" aria-hidden="true">›</span></button></li>`).join('')}</ul>`
    : '<p class="floor-booths__empty">이 층에는 공개된 부스가 없습니다.</p>';
}
// 목록에서 부스를 고르면 목록을 닫고 지도에서 그 위치를 보여 준다.
$('#floor-booths').onclick = e => {
  const id = e.target.closest?.('[data-id]')?.dataset.id; const booth = id && booths.find(b => b.id === id);
  if (booth) { closeSheet(); showOnMap({ type: 'booth', booth, floor: booth.floor, label: booth.name }).catch(showError); }
};
$('#floors').onclick = e => { if (e.target.dataset.floor) { floor = Number(e.target.dataset.floor); hidePick(); renderMap().catch(showError); } };
function setCategories(select, categories, includeAll = false) {
  const previous = select.value;
  const options = [new Option('미분류', ''), ...categories.map(name => new Option(name, name))];
  if (includeAll) options.unshift(new Option('전체', 'all', true));
  select.replaceChildren(...options);
  if (options.some(option => option.value === previous)) select.value = previous;
}
const locationKey = booth => booth.floor + ':' + canonicalRoom(booth.roomId, booth.floor);
function updateRoomFilter() {
  const select = $('#list-room');
  const previous = select.value;
  const level = Number($('#list-floor').value);
  const locations = new Map();
  for (const booth of booths) {
    if (!level || booth.floor === level) {
      locations.set(locationKey(booth), booth.floor + '층 · ' + roomName(booth));
    }
  }
  const sorted = [...locations].sort((a, b) => a[1].localeCompare(b[1], 'ko', { numeric: true }));
  select.replaceChildren(new Option('전체 장소', '', true), ...sorted.map(([key, label]) => new Option(label, key)));
  if (locations.has(previous)) select.value = previous;
}
function renderList() {
  const numbers = boothNumbers();
  const category = $('#category-filter').value;
  const level = Number($('#list-floor').value);
  const room = $('#list-room').value;
  const rest = $('#list-break').value;
  const shown = booths.filter(b =>
    (category === 'all' || (b.category || '') === category) &&
    (!level || b.floor === level) &&
    (!room || locationKey(b) === room) &&
    (!rest || Boolean(b.breakActive) === (rest === 'break'))
  );
  $('#filter-status').textContent = '전체 ' + booths.length + '개 중 ' + shown.length + '개 부스';
  $('#list').innerHTML = shown.length ? `<ul class="booth-list">${shown.map(b => `<li><button type="button" class="booth-row" data-id="${esc(b.id)}"><span class="booth-row__main"><span class="booth-row__name"><span class="booth-no">${numbers.get(b.id)}</span>${esc(b.name)}</span><span class="booth-row__meta">${b.floor}층 ${esc(roomName(b))} · ${esc(b.category || '미분류')}</span></span>${b.breakActive ? '<span class="booth-row__break">휴식 중</span>' : ''}<span class="booth-row__more" aria-hidden="true">›</span></button></li>`).join('')}</ul>` : '<p>표시할 부스가 없습니다.</p>';
}
$('#list').onclick = e => { const id = e.target.closest?.('[data-id]')?.dataset.id; const booth = id && booths.find(b => b.id === id); if (booth) detail(booth); };
$('#list-filters').onchange = event => {
  if (event.target.id === 'list-floor') updateRoomFilter();
  renderList();
};
$('#list-filters').onreset = () => {
  // reset 이벤트 이후 브라우저가 각 선택 상자의 기본값을 복원한다.
  requestAnimationFrame(() => {
    updateRoomFilter();
    renderList();
  });
};
// 보기 전환: 지도(화면 전체) · 전체 목록 · 부스 관리. 지도일 때만 화면 전체를 지도로 쓴다.
let mode = 'map';
function setMode(next) {
  mode = next;
  document.body.classList.toggle('map-mode', next === 'map');
  $('#map-view').hidden = next !== 'map';
  $('#list-view').hidden = next !== 'list';
  $('#management').hidden = next !== 'manage';
  $('#map-tab').setAttribute('aria-pressed', String(next === 'map'));
  $('#list-tab').setAttribute('aria-pressed', String(next === 'list'));
  closeFab(); closeSheet();
  if (next !== 'map') window.scrollTo(0, 0);
}
$('#map-tab').onclick = () => setMode('map');
$('#list-tab').onclick = () => setMode('list');

// ── 지도 확대·이동 ──
// SVG의 viewBox를 바꿔 확대·이동한다. 한 손가락은 끌어서 이동, 두 손가락은 벌려서 확대, 마우스는 휠로 확대.
const MAX_ZOOM = 6;
const view = { base: null, x: 0, y: 0, w: 0, h: 0 };
let svgEl = null;
function setupZoom(svg) {
  svgEl = svg;
  const [x, y, w, h] = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
  view.base = { x, y, w, h };
  Object.assign(view, { x, y, w, h });
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  updateZoomButtons();
}
function clampView() {
  const b = view.base;
  view.w = Math.min(b.w, Math.max(b.w / MAX_ZOOM, view.w));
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
  $('#zoom-out').disabled = zoom <= 1.01;
  $('#zoom-reset').disabled = zoom <= 1.01 && Math.abs(view.x - view.base.x) < 0.5 && Math.abs(view.y - view.base.y) < 0.5;
}
const toSvg = (clientX, clientY) => new DOMPoint(clientX, clientY).matrixTransform(svgEl.getScreenCTM().inverse());
function zoomAt(px, py, factor) {
  const b = view.base;
  const w = Math.min(b.w, Math.max(b.w / MAX_ZOOM, view.w / factor));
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
const normalize = value => String(value ?? '').toLowerCase().replace(/\s+/g, '');
function searchMap(query) {
  const q = normalize(query);
  if (!q) return [];
  const numbers = boothNumbers(), hits = [];
  for (const b of booths) {
    const name = normalize(b.name);
    const menu = (b.products || []).find(p => normalize(p.name).includes(q));
    const other = [b.category, roomName(b)].some(field => normalize(field).includes(q));
    if (!name.includes(q) && !menu && !other) continue;
    hits.push({ type: 'booth', booth: b, number: numbers.get(b.id), floor: b.floor, label: b.name,
      meta: `${b.floor}층 ${roomName(b)}${menu && !name.includes(q) ? ' · 메뉴 ' + menu.name : b.category ? ' · ' + b.category : ''}`,
      score: name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2 });
  }
  const boothPlaces = new Set(booths.map(locationKey)), seen = new Set();
  for (const r of rooms) {
    const key = r.floor + ':' + r.name;
    if (!normalize(r.name).includes(q) || boothPlaces.has(r.floor + ':' + r.id) || seen.has(key)) continue;
    seen.add(key);
    hits.push({ type: 'place', room: r, floor: r.floor, label: r.name, meta: `${r.floor}층 · 학교 공간`, score: 3 });
  }
  return hits.sort((a, b) => a.score - b.score || a.floor - b.floor).slice(0, 8);
}
let searchHits = [];
function renderSearch() {
  const input = $('#map-search'), list = $('#map-search-results');
  searchHits = searchMap(input.value);
  const open = Boolean(input.value.trim());
  list.hidden = !open;
  input.setAttribute('aria-expanded', String(open));
  list.innerHTML = searchHits.length
    ? searchHits.map((hit, i) => `<li role="option"><button type="button" data-hit="${i}">${hit.type === 'booth' ? `<span class="booth-no">${hit.number}</span>` : '<span class="place-dot" aria-hidden="true"></span>'}<span class="map-search__text"><b>${esc(hit.label)}</b><small>${esc(hit.meta)}</small></span></button></li>`).join('')
    : '<li class="map-search__empty">찾는 부스나 장소가 없어요.</li>';
}
async function chooseHit(hit) {
  $('#map-search-results').hidden = true;
  $('#map-search').setAttribute('aria-expanded', 'false');
  $('#map-search').value = hit.label;
  $('#map-search').blur();
  await showOnMap(hit);
}
async function showOnMap(hit) {
  if (mode !== 'map') setMode('map');
  if (floor !== hit.floor) { floor = hit.floor; await renderMap(); }
  const roomId = hit.type === 'booth' ? canonicalRoom(hit.booth.roomId, hit.booth.floor) : hit.room.id;
  const node = $('#map').querySelector(`[data-room="${CSS.escape(roomId)}"]`);
  if (node) focusNode(node);
  showPick(hit);
}
function showPick(hit) {
  const pick = $('#map-pick');
  pick.innerHTML = `<span class="map-pick__text"><b>${esc(hit.label)}</b><small>${esc(hit.type === 'booth' ? `${hit.booth.floor}층 ${roomName(hit.booth)}${hit.booth.breakActive ? ' · 휴식 중' : ''}` : hit.meta)}</small></span>${hit.type === 'booth' ? '<button type="button" id="pick-detail">자세히</button>' : ''}<button type="button" id="pick-close" class="map-pick__close" aria-label="닫기">✕</button>`;
  pick.hidden = false;
  if (hit.type === 'booth') $('#pick-detail').onclick = () => detail(hit.booth);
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
  fabToggle.setAttribute('aria-expanded', 'true'); fabToggle.setAttribute('aria-label', '부스 메뉴 닫기');
}
function closeFab() {
  if (!$('#map-fab').classList.contains('is-open')) return;
  $('#map-fab').classList.remove('is-open'); fabItems.inert = true;
  fabToggle.setAttribute('aria-expanded', 'false'); fabToggle.setAttribute('aria-label', '부스 메뉴 열기');
}
fabToggle.onclick = () => $('#map-fab').classList.contains('is-open') ? closeFab() : openFab();
fabItems.onclick = e => {
  const action = e.target.closest?.('[data-fab]')?.dataset.fab;
  if (!action) return;
  closeFab();
  if (action === 'floor') openSheet();
  else if (action === 'list') setMode('list');
  else if (action === 'manage') $('#manage').click();
};
function syncManageItem() { $('[data-fab="manage"]').hidden = $('#manage').hidden; }
// ── 이 층 부스 목록(아래에서 올라오는 시트) ──
function openSheet() { hidePick(); $('#booth-sheet').hidden = false; $('#booth-sheet-close').focus(); }
function closeSheet() { $('#booth-sheet').hidden = true; }
$('#booth-sheet-close').onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeFab(); closeSheet(); } });
document.addEventListener('click', e => { if (!e.target.closest?.('#map-fab')) closeFab(); });

function showError(error) { $('#message').textContent = error.message || '정보를 불러오지 못했습니다.'; }
async function reload() {
  await renderMap(); renderList(); await ensureAppCheck();
  const data = (await listBooths()).data;
  const name = typeof data.festivalName === 'string' && data.festivalName.trim() ? data.festivalName.trim() : '복성고 축제은행';
  $('#site-name').textContent = name;
  document.title = `부스 지도 · ${name}`;
  setCategories($('#category-filter'), data.categories || [], true);
  booths = data.booths || [];
  updateRoomFilter();
  await renderMap(); renderList();
}
function editBooth(b = {}) {
  const form = $('#booth-form');
  fillBoothForm(form, b, isAdmin);
  form.scrollIntoView({behavior:'smooth'});
}
$('#manage').onclick = async () => {
  if (mode === 'manage') { setMode('map'); return; }
  setMode('manage');
  if (!auth.currentUser) { $('#manager-message').textContent = '은행에서 로그인한 뒤 이용하세요.'; return; }
  const user = auth.currentUser;
  try {
    await ensureAppCheck(); const data = (await listManaged()).data;
    if (auth.currentUser !== user || $('#management').hidden) return;
    setCategories($('#booth-form').elements.category, data.categories || []);
    isAdmin = data.admin; managed = data.booths || [];
    $('#manager-message').textContent = isAdmin ? '부스를 등록하고 관리할 수 있습니다.' : '배정된 부스만 관리할 수 있습니다.';
    $('#admin-fields').hidden = !isAdmin;
    $('#managed-list').innerHTML = (isAdmin ? '<button id="new-booth">새 부스 등록</button>' : '') + managed.map(b => `<p>${esc(b.name)} <button data-id="${esc(b.id)}">수정</button></p>`).join('');
    $('#managed-list').onclick = e => { if (e.target.id === 'new-booth') editBooth(); else { const b = managed.find(x => x.id === e.target.dataset.id); if (b) editBooth(b); } };
  } catch (error) { $('#manager-message').textContent = error.message || '관리 권한이 없습니다.'; }
};
$('#booth-form').onsubmit = async e => {
  e.preventDefault(); const f = e.currentTarget;
  $('#form-message').textContent = '저장 중입니다…';
  try { await ensureAppCheck(); await saveBooth(boothValues(f)); $('#manager-message').textContent = '저장했습니다. 부스 관리를 다시 열면 목록이 갱신됩니다.'; f.hidden=true; await reload(); }
  catch(error) { $('#form-message').textContent = error.message || '저장하지 못했습니다.'; }
};
let authRevision = 0;
let stopBankProfile;
let canReserve = false;
function updateBankShortcuts(profile, authTime) {
  const active = profile?.status === 'active';
  const role = profile?.role === 'class_rep' ? 'booth_rep' : profile?.role;
  const payment = $('#bank-payment');
  const topup = $('#bank-topup');
  payment.hidden = !active || (profile?.boothSession && profile.boothSession.authTime === authTime) || !['member', 'student', 'booth_rep', 'admin1', 'admin', 'admin2', 'admin3', 'field_admin'].includes(role);
  canReserve = !payment.hidden;
  const booking = $('#class-reserve');
  if (booking) booking.hidden = !canReserve;
  topup.hidden = payment.hidden;
  topup.href = ['admin1', 'admin', 'admin2', 'admin3', 'field_admin'].includes(role) ? '../points.html' : '../topup.html';
}

onAuthStateChanged(auth, async user => {
  const revision = ++authRevision;
  stopBankProfile?.();
  updateBankShortcuts(null);
  $('#manage').hidden = true;
  syncManageItem();
  $('#management').hidden = true;
  $('#booth-form').hidden = true;
  $('#managed-list').replaceChildren();
  isAdmin = false; managed = [];
  if (!user) return;
  const token = await user.getIdTokenResult();
  if (revision !== authRevision) return;
  stopBankProfile = onSnapshot(doc(getFirestore(), 'users', user.uid), { includeMetadataChanges: true }, snapshot => {
    if (revision === authRevision && !snapshot.metadata.fromCache) updateBankShortcuts(snapshot.data(), token.claims.auth_time);
  }, () => { if (revision === authRevision) updateBankShortcuts(null); });
  try {
    await ensureAppCheck();
    const data = (await listManaged()).data;
    if (revision !== authRevision || auth.currentUser?.uid !== user.uid) return;
    $('#manage').hidden = !(data.admin || data.booths?.length);
    syncManageItem();
  } catch (error) {
    if (revision !== authRevision) return;
    if (error.code !== 'functions/permission-denied') showError(error);
  }
});
try { rooms = await (await fetch('./maps/rooms.json')).json(); $('#booth-form').elements.room.innerHTML = rooms.map(r=>`<option value="${r.floor}:${esc(r.id)}">${r.floor}층 ${esc(r.name)}</option>`).join(''); await reload(); } catch(error) { showError(error); }

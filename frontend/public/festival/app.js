import { functions, ensureAppCheck } from '../reservation/js/firebase.js?v=20261117-1';
import { auth } from '../reservation/js/firebase-staff.js?v=20261117-1';
import { getFirestore, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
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
  const circle = document.createElementNS(SVG_NS, 'circle'); circle.setAttribute('cx', x + 5.5); circle.setAttribute('cy', y + 5.5); circle.setAttribute('r', 4.2);
  const text = document.createElementNS(SVG_NS, 'text'); text.setAttribute('x', x + 5.5); text.setAttribute('y', y + 5.6); text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central'); text.setAttribute('transform', `rotate(-90 ${x + 5.5} ${y + 5.6})`); text.textContent = number;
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
  $('#floors').innerHTML = [1,2,3,4,5].map(n => `<button data-floor="${n}" aria-pressed="${n === floor}">${n}층</button>`).join('');
}
$('#floors').onclick = e => { if (e.target.dataset.floor) { floor = Number(e.target.dataset.floor); renderMap().catch(showError); } };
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
for (const [id, showMap] of [['#map-tab',true],['#list-tab',false]]) $(id).onclick = () => { $('#map-view').hidden = !showMap; $('#list-view').hidden = showMap; $('#map-tab').setAttribute('aria-pressed',showMap); $('#list-tab').setAttribute('aria-pressed',!showMap); };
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
  const form = $('#booth-form'); form.hidden = false; form.elements.id.value = b.id || ''; form.elements.id.readOnly = Boolean(b.id) || !isAdmin;
  form.elements.shortcutUrl.value = b.shortcutUrl || '';
  form.elements.batchSize.value = b.batchSize ?? 1;
  form.elements.category.value = b.category || '';
  form.elements.name.value = b.name || ''; form.elements.description.value = b.description || ''; form.elements.products.value = (b.products || []).map(p => `${p.name} | ${p.price} | ${p.description || ''}`).join('\n');
  form.elements.breakActive.checked = !!b.breakActive; form.elements.visible.checked = !!b.visible;
  if (b.roomId && b.floor) form.elements.room.value = `${b.floor}:${canonicalRoom(b.roomId, b.floor)}`;
  else form.elements.room.selectedIndex = 0;
  $('#form-message').textContent = '';
  form.scrollIntoView({behavior:'smooth'});
}
$('#manage').onclick = async () => {
  $('#management').hidden = !$('#management').hidden; if ($('#management').hidden) return;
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
  e.preventDefault(); const f = e.currentTarget, [selectedFloor,roomId] = f.elements.room.value.split(':');
  $('#form-message').textContent = '저장 중입니다…';
  const products = f.elements.products.value.split('\n').map(s => s.trim()).filter(Boolean).map(line => { const [name,price,description=''] = line.split('|').map(x=>x.trim()); return {name,price:Number(price),description}; });
  try { await ensureAppCheck(); await saveBooth({ id:f.elements.id.value, name:f.elements.name.value, category:f.elements.category.value, shortcutUrl:f.elements.shortcutUrl.value.trim(), description:f.elements.description.value, products, batchSize:f.elements.batchSize.valueAsNumber, breakActive:f.elements.breakActive.checked, floor:Number(selectedFloor), roomId, visible:f.elements.visible.checked }); $('#manager-message').textContent = '저장했습니다. 부스 관리를 다시 열면 목록이 갱신됩니다.'; f.hidden=true; await reload(); }
  catch(error) { $('#form-message').textContent = error.message || '저장하지 못했습니다.'; }
};
let authRevision = 0;
let stopBankProfile;
let canReserve = false;
function updateBankShortcuts(profile, authTime) {
  const active = profile?.status === 'active';
  const role = profile?.role;
  const payment = $('#bank-payment');
  const topup = $('#bank-topup');
  payment.hidden = !active || (profile?.boothSession && profile.boothSession.authTime === authTime) || !['member', 'student', 'class_rep', 'admin1', 'admin', 'admin2', 'admin3', 'field_admin'].includes(role);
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
  } catch (error) {
    if (revision !== authRevision) return;
    if (error.code !== 'functions/permission-denied') showError(error);
  }
});
try { rooms = await (await fetch('./maps/rooms.json')).json(); $('#booth-form').elements.room.innerHTML = rooms.map(r=>`<option value="${r.floor}:${esc(r.id)}">${r.floor}층 ${esc(r.name)}</option>`).join(''); await reload(); } catch(error) { showError(error); }

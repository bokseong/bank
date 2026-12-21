// 부스 지도(frontend/public/festival/maps/floor{층}.svg, rooms.json)를 배치 데이터에서 만든다.
// 실행: node scripts/assets/festival-map.mjs
//
// 배치 데이터는 scripts/assets/festival-map-plan.json이다. 층마다 블록 목록이 있고, 블록 하나가 칸 하나다.
//   t: room(방·누르면 부스 정보) facility(화장실·E/V 등) stairs(계단) corridor(복도) bridge(연결복도)
//      void(부스를 두지 않는 실·들어갈 수 없는 곳) garden(정원) garden-below(아래층 정원 자리) label(글자만)
//      building(건물 테두리, text가 건물 이름)
//   x, y, w, h: 그림 좌표. 그림은 가로로 그리고(위가 후관동, 아래가 본관동),
//               지도 화면(festival/app.js)이 90도 돌려 휴대폰 세로 화면에 맞춘다.
//   room은 id(부스 위치 roomId와 맞아야 함), name(장소 이름), kind(class·special·etc·council)를 가진다.
//   text가 있으면 지도에는 그 글자를 보여 준다(긴 이름 줄이기). 줄바꿈(\n)으로 여러 줄.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PLAN = fileURLToPath(new URL('./festival-map-plan.json', import.meta.url));
const OUT = fileURLToPath(new URL('../../frontend/public/festival/maps/', import.meta.url));
const ROOM_ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const KINDS = ['class', 'special', 'etc', 'council'];
const TYPES = ['room', 'facility', 'stairs', 'corridor', 'bridge', 'void', 'garden', 'garden-below', 'label', 'building'];

const round = (n) => Math.round(n * 10) / 10;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const text = (x, y, s, attrs = '') => `<text x="${round(x)}" y="${round(y)}" text-anchor="middle" dominant-baseline="central"${attrs}>${esc(s)}</text>`;
const rect = (b, attrs = '') => `<rect x="${round(b.x)}" y="${round(b.y)}" width="${round(b.w)}" height="${round(b.h)}"${attrs} />`;
const lines = (b, fallback = '') => String(b.text ?? fallback).split('\n').filter(Boolean);
// 여러 줄은 휴대폰에서 위아래로 쌓이도록 그림의 x 방향으로 나눠 놓는다.
const stacked = (b, list, size) => list.map((line, i) => text(b.x + b.w / 2 + (i - (list.length - 1) / 2) * (size + 2), b.y + b.h / 2, line, ` font-size="${size}"`)).join('');

function check(plan) {
  const seen = new Set();
  for (const [floor, blocks] of Object.entries(plan.floors)) {
    blocks.forEach((b, i) => {
      const where = `${floor}층 ${i + 1}번째 블록`;
      if (!TYPES.includes(b.t)) throw Error(`${where}: 알 수 없는 종류 ${b.t}`);
      if (![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.w <= 0 || b.h <= 0) throw Error(`${where}: 위치·크기를 확인하세요.`);
      if (b.t !== 'room' && b.t !== 'garden') return;
      if (!ROOM_ID.test(b.id || '')) throw Error(`${where}: 방 id는 영문 소문자·숫자·-·_만 쓸 수 있습니다 (${b.id}).`);
      if (!b.name) throw Error(`${where}: 방 이름이 없습니다.`);
      if (!KINDS.includes(b.kind)) throw Error(`${where}: 방 분류를 확인하세요 (${b.kind}).`);
      const key = `${floor}:${b.id}`;
      if (seen.has(key)) throw Error(`${floor}층에 같은 방 id가 두 번 있습니다: ${b.id}`);
      seen.add(key);
    });
  }
}

function svgFor(floor, blocks) {
  const pad = 6;
  const minX = Math.min(...blocks.map((b) => b.x)) - pad, minY = Math.min(...blocks.map((b) => b.y)) - pad;
  const maxX = Math.max(...blocks.map((b) => b.x + b.w)) + pad, maxY = Math.max(...blocks.map((b) => b.y + b.h)) + pad;
  const of = (...types) => blocks.filter((b) => types.includes(b.t));
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(minX)} ${round(minY)} ${round(maxX - minX)} ${round(maxY - minY)}" font-family="Pretendard, 'Noto Sans KR', 'Noto Sans CJK KR', sans-serif">`);
  out.push(`<title>순천복성고 ${floor}층 축제 지도</title>`);
  // 건물 테두리는 맨 아래에 깔고, 이름은 휴대폰 화면에서 테두리 위쪽 띠에 오도록 그림의 왼쪽 끝에 둔다.
  out.push(`<g id="buildings">${of('building').map((b) => `<g class="building">${rect(b, ' rx="3"')}${text(b.x + 6, b.y + b.h / 2, lines(b).join(' '), ' font-size="6"')}</g>`).join('')}</g>`);
  out.push(`<g id="plains">${of('corridor', 'bridge', 'void', 'garden', 'garden-below').map((b) => {
    const list = lines(b);
    // 정원은 휴대폰에서 세로로 긴 띠라 글자를 띠 방향으로 둔다(x·y 속성이 없으면 지도 화면이 글자를 돌리지 않는다).
    const label = !list.length ? '' : b.t.startsWith('garden')
      ? `<text transform="translate(${round(b.x + b.w / 2)} ${round(b.y + b.h / 2)})" text-anchor="middle" dominant-baseline="central" font-size="5.5">${esc(list.join(' '))}</text>`
      : stacked(b, list, b.t === 'bridge' ? 4.8 : 5);
    const place = b.t === 'bridge' && b.id ? ` data-room="${esc(b.id)}" data-name="${esc(b.name)}"` : '';
    return `<g class="plain ${b.t}"${place}>${rect(b)}${label}</g>`;
  }).join('')}</g>`);
  out.push(`<g id="facilities">${of('facility').map((b) => `<g class="facility">${rect(b, ' rx="1"')}${stacked(b, lines(b), 4.5)}</g>`).join('')}</g>`);
  out.push(`<g id="stairs">${of('stairs').map((b) => {
    const steps = [];
    for (let y = b.y + 4; y < b.y + b.h - 2; y += 4) steps.push(`<line x1="${round(b.x + 2)}" x2="${round(b.x + b.w - 2)}" y1="${round(y)}" y2="${round(y)}" />`);
    return `<g class="stairs" aria-label="계단">${rect(b)}${steps.join('')}</g>`;
  }).join('')}</g>`);
  out.push(`<g id="rooms">${of('room').map((b) => `<g id="room-${esc(b.id)}" class="room ${b.kind}" data-room="${esc(b.id)}" data-name="${esc(b.name)}" data-floor="${floor}">${rect(b, ' rx="1.5"')}${stacked(b, lines(b, b.name), 7)}</g>`).join('')}</g>`);
  out.push(`<g id="labels">${of('label').map((b) => text(b.x + b.w / 2, b.y + b.h / 2, lines(b).join(' '), ` class="map-label${b.strong ? ' strong' : ''}" font-size="${b.strong ? 6 : 4.5}"`)).join('')}</g>`);
  out.push('</svg>');
  return out.join('\n') + '\n';
}

const plan = JSON.parse(readFileSync(PLAN, 'utf8'));
check(plan);
const rooms = [];
const floors = Object.keys(plan.floors).map(Number).sort((a, b) => a - b);
for (const floor of floors) {
  const blocks = plan.floors[floor] || [];
  if (!blocks.length) throw Error(`${floor}층 배치가 비어 있습니다.`);
  writeFileSync(OUT + `floor${floor}.svg`, svgFor(floor, blocks));
  // rooms.json 순서가 부스 번호 순서다: 휴대폰 화면 위(그림 왼쪽)에서 아래로, 같은 줄이면 왼쪽(그림 아래)부터.
  const ordered = blocks.filter((b) => b.t === 'room' || b.t === 'garden').sort((a, b) => a.x - b.x || b.y - a.y);
  rooms.push(...ordered.map((b) => ({ floor, id: b.id, name: b.name, kind: b.kind, x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) })));
}
writeFileSync(OUT + 'rooms.json', JSON.stringify(rooms, null, 2) + '\n');
console.log(`지도 ${floors.length}개 층, 장소 ${rooms.length}곳을 만들었습니다.`);

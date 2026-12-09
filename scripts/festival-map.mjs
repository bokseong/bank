// 부스 지도(frontend/public/festival/maps/floor1~5.svg, rooms.json)를 학교 층별 배치표에서 만든다.
// 실행: node scripts/festival-map.mjs
// 방 배치를 바꿀 때는 아래 FLOORS 표만 고치고 다시 실행한다.
//
// 그림은 배치표처럼 가로로 그린다(왼쪽이 계단·출입구 쪽, 위가 후관동, 아래가 본관동).
// 지도 화면(festival/app.js)이 90도 돌려 휴대폰 세로 화면에 맞춘다.
// 방의 id는 이미 등록된 부스 위치(roomId)와 맞아야 하므로, 같은 방이면 예전 id를 그대로 쓴다.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../frontend/public/festival/maps/', import.meta.url));

// x 구간: 서쪽(계단·출입구 쪽) 0..190, 가운데 190..222, 동쪽 222..400
const X = { west: 0, center: 190, east: 222, end: 400 };
// y 구간
const Y = {
  bokseong: [0, 44],
  rear: [50, 112], // 후관동: 복도 50..62, 방 62..112
  garden: [112, 136],
  main: [136, 198], // 본관동: 복도 136..148, 방 148..198
};
const CORRIDOR = 12;

// [이름, id, 종류, 너비 비율]. 종류: class(교실) special(특별실) etc(그 밖) / null이면 방이 아닌 칸
const r = (name, id, kind = 'special', w = 1) => ({ name, id, kind, w });

const FLOORS = {
  1: {
    rearWest: { big: r('주차장', 'parking', 'etc'), link: null, room: r('시청각실', 'av'), roomSpansStairs: true },
    rearEast: [r('연수실', 'training', 'etc'), r('통합교육지원실Ⅰ', 'inclusive1', 'etc'), r('STEAM 수업실', 'steam')],
    rearToilet: 0.5,
    mainWest: [r('CCTV관제실', 'cctv', 'etc'), r('행정실', 'admin', 'etc', 1.3), r('교장실', 'principal', 'etc', 1.3), r('소통의 장', 'sotong', 'special', 1.15), r('평가관리실', 'eval', 'etc', 1.1)],
    mainWestToilet: { at: 0.55, label: '교직원' },
    // 1층 본관 동쪽은 복도 쪽에도 방이 있다.
    mainEastUpper: [r('문서고', 'archive', 'etc', 0.8), r('인쇄실', 'print', 'etc', 0.8), r('전환교육실', 'transition', 'etc', 1.4), { ...r('통합교육지원실Ⅲ', 'inclusive3', 'etc', 1.4), label: '통합지원실Ⅲ' }],
    mainEast: [r('교무실', 'teachers', 'etc', 1.4), r('방송실', 'broadcast', 'etc', 0.7), r('보건실', 'nurse', 'etc', 0.7), { ...r('Wee Class 상담실', 'wee', 'etc', 1.1), label: 'Wee 상담실' }, r('학생생활안전부', 'studentaff', 'etc', 1.1)],
    bridge: '',
    bokseong: true,
  },
  2: {
    rearWest: { big: r('급식실', 'cafeteria'), link: '급식실 연결복도', room: r('도서관', 'library-a') },
    rearEast: [r('전산실', 'lab-it'), r('AI스마트실', 'computer'), r('통합교육지원실Ⅱ', 'inclusive2', 'etc', 1.4), r('커리어존·진로상담실', 'career', 'special', 1.4)],
    rearToilet: 0.38,
    mainWest: [r('1-1', 'c1-1', 'class'), r('1-2', 'c1-2', 'class'), r('1-3', 'c1-3', 'class'), r('1-4', 'c1-4', 'class'), r('1학년실', 'g1office', 'etc', 2.4)],
    mainWestToilet: { at: 0.47 },
    mainEast: [r('1-5', 'c1-5', 'class'), r('1-6', 'c1-6', 'class'), r('1-7', 'c1-7', 'class'), r('1-8', 'c1-8', 'class')],
    mainEastToilet: 0.5,
    studyCafe: { ...r('스터디 카페', 'study-cafe1', 'special'), label: '☕' },
    bridge: '또링 또링',
  },
  3: {
    rearWest: { big: r('체육관', 'hall'), link: '체육관 연결복도', room: r('리소스룸', 'library-b') },
    rearEast: [r('화학실험실', 'chem', 'special', 1.4), r('과학준비실', 'prep3', 'etc', 0.75), r('과학중점부', 'sci', 'etc', 0.75), r('창의융합과학실', 'fusion', 'special', 1.4)],
    rearToilet: 0.5, rearToiletLabel: '교직원',
    mainWest: [r('2-1', 'c2-1', 'class'), r('2-2', 'c2-2', 'class'), r('2-3', 'c2-3', 'class'), r('2-4', 'c2-4', 'class'), r('2학년실', 'g2office', 'etc', 1.3), r('합동교과연구실', 'joint', 'special', 1.3)],
    mainWestToilet: { at: 0.47 },
    mainEast: [r('2-5', 'c2-5', 'class'), r('2-6', 'c2-6', 'class'), r('2-7', 'c2-7', 'class'), r('2-8', 'c2-8', 'class')],
    mainEastToilet: 0.5,
    studyCafe: { ...r('스터디 카페', 'study-cafe2', 'special'), label: '☕' },
    bridge: '톡톡 큐브',
  },
  4: {
    rearWest: { big: null, bigLabel: '체육관 (3층 입장)', link: null, room: r('멀티어학실', 'lang'), roomTop: { ...r('여교사 휴게실', 'f-lounge', 'etc'), label: '여교사휴게실' } },
    rearEast: [r('물리실험실', 'phys', 'special', 1.4), r('물리준비실', 'pprep', 'etc', 0.75), r('지학준비실', 'eprep', 'etc', 0.75), r('지구과학실험실', 'earth', 'special', 1.4)],
    rearToilet: 0.5,
    mainWest: [r('3-1', 'c3-1', 'class'), r('3-2', 'c3-2', 'class'), r('3-3', 'c3-3', 'class'), r('3-4', 'c3-4', 'class'), r('3학년실', 'g3office', 'etc', 1.3), r('스마트진학정보실', 'jinhak', 'special', 1.3)],
    mainWestToilet: { at: 0.47 },
    mainEast: [r('3-5', 'c3-5', 'class'), r('3-6', 'c3-6', 'class'), r('3-7', 'c3-7', 'class'), r('3-8', 'c3-8', 'class')],
    mainEastToilet: 0.5,
    studyCafe: { ...r('스터디 카페', 'study-cafe3', 'special'), label: '☕' },
    bridge: '뉴런',
  },
  5: {
    rearWest: { big: null, bigLabel: '체육관 (3층 입장)', link: null, room: r('음악실', 'music'), roomTop: r('원격수업지원실', 'remote', 'etc') },
    rearEast: [r('미술준비실', 'art-prep', 'etc', 0.6), r('미술실', 'art', 'special', 1.6), r('톡톡해결실', 'toktok', 'special', 1.8)],
    rearToilet: 0.5,
    mainRoof: true,
    bridge: '옥상정원',
  },
};

// 복성관(별관). 배치표에 층이 없어 1층 지도 위쪽에 따로 그린다.
const BOKSEONG = {
  left: r('멀티플 복성', 'multi-bokseong', 'special'),
  right: r('스터디 복성', 'study-bokseong', 'special'),
  upper: [r('동아리실Ⅰ', 'club1', 'special', 1.4), null, r('동아리실Ⅱ', 'club2', 'special', 1.4)],
  lower: [r('관리실Ⅰ', 'manage1', 'etc'), r('관리실Ⅱ', 'manage2', 'etc'), { ...r('학생생활안전부(복성관)', 'safety-bokseong', 'etc', 1.3), label: '학생생활안전부' }, r('남교사 휴게실', 'm-lounge', 'etc')],
};

const round = (n) => Math.round(n * 10) / 10;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function split(items, x0, x1) {
  const total = items.reduce((sum, item) => sum + (item?.w ?? 0.5), 0);
  let x = x0;
  return items.map((item) => {
    const w = ((item?.w ?? 0.5) / total) * (x1 - x0);
    const cell = { item, x, w };
    x += w;
    return cell;
  });
}

function build(floor) {
  const spec = FLOORS[floor];
  const rooms = [], facilities = [], plains = [], labels = [], stairs = [];
  const room = (item, x, y, w, h) => { if (item) rooms.push({ ...item, floor, x: round(x), y: round(y), w: round(w), h: round(h) }); };
  const facility = (text, x, y, w, h) => facilities.push({ text, x, y, w, h });
  const plain = (cls, x, y, w, h, lines = []) => plains.push({ cls, x, y, w, h, lines });
  const stair = (x, y, w, h) => stairs.push({ x, y, w, h });

  // 후관동
  const [ry0, ry1] = Y.rear, roomTop = ry0 + CORRIDOR;
  const rw = spec.rearWest;
  if (rw.big) room(rw.big, 0, ry0, 88, ry1 - ry0); else plain('void', 0, ry0, 88, ry1 - ry0, [rw.bigLabel]);
  if (rw.link === null && floor >= 4) plain('void', 88, ry0, 28, ry1 - ry0);
  else {
    stair(88, ry0, 12, ry1 - ry0);
    if (rw.link) facility(rw.link, 100, ry0, 16, ry1 - ry0); else plain('corridor', 100, ry0, 16, ry1 - ry0);
  }
  if (rw.roomSpansStairs) room(rw.room, 116, ry0, 74, ry1 - ry0);
  else {
    if (rw.roomTop) { room(rw.roomTop, 116, ry0, 24, ry1 - ry0); room(rw.room, 140, ry0, 36, ry1 - ry0); }
    else room(rw.room, 116, ry0, 60, ry1 - ry0);
    stair(176, ry0, 14, ry1 - ry0);
  }
  plain('bridge', X.center, ry0, X.east - X.center, ry1 - ry0, spec.bridge ? ['연결복도', spec.bridge] : []);
  plain('corridor', X.east, ry0, X.end - X.east, CORRIDOR);
  const rearToiletX = X.east + (X.end - X.east) * spec.rearToilet - 9;
  facility('🚻', rearToiletX, ry0 + 1, 18, CORRIDOR - 2);
  if (spec.rearToiletLabel) labels.push({ text: spec.rearToiletLabel, x: rearToiletX - 12, y: ry0 + CORRIDOR / 2 });
  for (const cell of split(spec.rearEast, X.east, X.end)) room(cell.item, cell.x, roomTop, cell.w, ry1 - roomTop);

  // 가온 중앙정원과 출입구
  const [gy0, gy1] = Y.garden;
  if (floor === 1) {
    plain('garden', X.east + 8, gy0 + 3, X.end - X.east - 16, gy1 - gy0 - 6, ['가온 중앙정원']);
    plain('corridor', 0, gy0, X.east, gy1 - gy0);
    labels.push({ text: '출입구', x: X.center - 24, y: (gy0 + gy1) / 2, strong: true });
  } else {
    plain('garden-below', X.east + 8, gy0 + 3, X.end - X.east - 16, gy1 - gy0 - 6, ['가온 중앙정원 (1층)']);
  }

  // 본관동
  const [my0, my1] = Y.main, mainRoomTop = my0 + CORRIDOR;
  stair(0, my0, 14, my1 - my0);
  if (spec.mainRoof) {
    plain('void', 14, my0, X.center - 14, my1 - my0, ['옥상']);
    plain('void', X.east, my0, X.end - X.east, my1 - my0, ['옥상']);
  } else {
    plain('corridor', 14, my0, X.center - 14, CORRIDOR);
    for (const cell of split(spec.mainWest, 14, X.center)) room(cell.item, cell.x, mainRoomTop, cell.w, my1 - mainRoomTop);
    const t = spec.mainWestToilet, tx = 14 + (X.center - 14) * t.at - 9;
    facility('🚻', tx, my0 + 1, 18, CORRIDOR - 2);
    if (t.label) labels.push({ text: t.label, x: tx - 12, y: my0 + CORRIDOR / 2 });
    if (spec.mainEastUpper) {
      const split1 = my0 + 22;
      for (const cell of split(spec.mainEastUpper, X.east, X.end)) room(cell.item, cell.x, my0, cell.w, split1 - my0);
      for (const cell of split(spec.mainEast, X.east, X.end)) room(cell.item, cell.x, split1, cell.w, my1 - split1);
    } else {
      plain('corridor', X.east, my0, X.end - X.east, CORRIDOR);
      for (const cell of split(spec.mainEast, X.east, X.end)) room(cell.item, cell.x, mainRoomTop, cell.w, my1 - mainRoomTop);
      facility('🚻', X.east + (X.end - X.east) * spec.mainEastToilet - 22, my0 + 1, 18, CORRIDOR - 2);
      if (spec.studyCafe) room(spec.studyCafe, X.end - 44, my0, 44, CORRIDOR);
    }
  }
  facility('E/V', X.center, my0, 14, my1 - my0);
  stair(X.center + 14, my0, X.east - X.center - 14, my1 - my0);

  // 복성관
  let minY = Y.rear[0] - 14;
  if (spec.bokseong) {
    const [by0, by1] = Y.bokseong, mid = (by0 + by1) / 2;
    minY = by0 - 14;
    room(BOKSEONG.left, X.east - 40, by0, 40, by1 - by0);
    stair(X.east, by0, 12, by1 - by0);
    const inner0 = X.east + 12, inner1 = X.end - 52;
    split(BOKSEONG.upper, inner0, inner1).forEach((cell) => (cell.item ? room(cell.item, cell.x, by0, cell.w, mid - by0) : facility('🚻', cell.x, by0, cell.w, mid - by0)));
    split(BOKSEONG.lower, inner0, inner1).forEach((cell) => room(cell.item, cell.x, mid, cell.w, by1 - mid));
    stair(inner1, by0, 12, by1 - by0);
    room(BOKSEONG.right, inner1 + 12, by0, 40, by1 - by0);
    labels.push({ text: '복성관', x: X.east - 44, y: by0 + 4, strong: true, anchor: 'end' });
  }
  labels.push({ text: '후관동', x: 2, y: Y.rear[0] - 5, strong: true, anchor: 'start' });
  labels.push({ text: '본관동', x: 2, y: Y.main[1] + 7, strong: true, anchor: 'start' });
  return { rooms, facilities, plains, labels, stairs, minY };
}

function svgFor(floor) {
  const { rooms, facilities, plains, labels, stairs, minY } = build(floor);
  const maxY = Y.main[1] + 14, pad = 4;
  const viewBox = [-pad, minY, X.end + pad * 2, maxY - minY].join(' ');
  const text = (x, y, s, attrs = '') => `<text x="${round(x)}" y="${round(y)}" text-anchor="middle" dominant-baseline="central"${attrs}>${esc(s)}</text>`;
  const rect = (o, attrs = '') => `<rect x="${round(o.x)}" y="${round(o.y)}" width="${round(o.w)}" height="${round(o.h)}"${attrs} />`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" font-family="Pretendard, 'Noto Sans KR', 'Noto Sans CJK KR', sans-serif">`);
  out.push(`<title>순천복성고 ${floor}층 축제 지도</title>`);
  const plainText = (p) => {
    if (!p.lines.length) return '';
    // 정원은 휴대폰에서 세로로 긴 띠라 글자를 띠 방향으로 둔다(x·y 속성이 없으면 지도 화면이 글자를 돌리지 않는다).
    if (p.cls.startsWith('garden')) return `<text transform="translate(${round(p.x + p.w / 2)} ${round(p.y + p.h / 2)})" text-anchor="middle" dominant-baseline="central" font-size="5.5">${esc(p.lines[0])}</text>`;
    // 여러 줄은 휴대폰에서 위아래로 쌓이도록 그림의 x 방향으로 나눠 놓는다.
    return p.lines.map((line, i) => text(p.x + p.w / 2 + (i - (p.lines.length - 1) / 2) * 7, p.y + p.h / 2, line, ` font-size="${i ? 5 : 4.5}"`)).join('');
  };
  out.push(`<g id="plains">${plains.map((p) => `<g class="plain ${p.cls}">${rect(p)}${plainText(p)}</g>`).join('')}</g>`);
  out.push(`<g id="facilities">${facilities.map((f) => `<g class="facility">${rect(f, ' rx="1"')}${text(f.x + f.w / 2, f.y + f.h / 2, f.text, ' font-size="4.5"')}</g>`).join('')}</g>`);
  out.push(`<g id="stairs">${stairs.map((s) => {
    const lines = [];
    for (let y = s.y + 4; y < s.y + s.h - 2; y += 4) lines.push(`<line x1="${round(s.x + 2)}" x2="${round(s.x + s.w - 2)}" y1="${round(y)}" y2="${round(y)}" />`);
    return `<g class="stairs" aria-label="계단">${rect(s)}${lines.join('')}</g>`;
  }).join('')}</g>`);
  out.push(`<g id="rooms">${rooms.map((o) => `<g id="room-${o.id}" class="room ${o.kind}" data-room="${o.id}" data-name="${esc(o.name)}" data-floor="${floor}">${rect(o, ' rx="1.5"')}${text(o.x + o.w / 2, o.y + o.h / 2, o.label || o.name, ' font-size="7"')}</g>`).join('')}</g>`);
  out.push(`<g id="labels">${labels.map((l) => `<text class="map-label${l.strong ? ' strong' : ''}" x="${round(l.x)}" y="${round(l.y)}" text-anchor="${l.anchor || 'middle'}" dominant-baseline="central" font-size="${l.strong ? 6 : 4.5}">${esc(l.text)}</text>`).join('')}</g>`);
  out.push('</svg>');
  return { svg: out.join('\n') + '\n', rooms };
}

const allRooms = [];
for (const floor of [1, 2, 3, 4, 5]) {
  const { svg, rooms } = svgFor(floor);
  writeFileSync(OUT + `floor${floor}.svg`, svg);
  allRooms.push(...rooms.map(({ floor: f, id, name, kind, x, y, w, h }) => ({ floor: f, id, name, kind, x, y, w, h })));
}
writeFileSync(OUT + 'rooms.json', JSON.stringify(allRooms, null, 2) + '\n');
console.log(`지도 5개 층, 장소 ${allRooms.length}곳을 만들었습니다.`);

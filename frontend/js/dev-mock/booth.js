import roomCodes from "../../../functions/booth-room-codes.json";
// 미리보기 전용: 은행 '부스 관리' 화면이 부르는 서버 기능(festivalDesk, listManagedFestivalBooths, saveFestivalBooth 등)을 흉내 낸다.
// 부스 대표(또는 관리자)는 주소에 ?role=booth_rep&mode=booth 를 붙이면 '부스 모드'로 들어간 상태로 보인다.
import { ROLE } from "./public/role.js";

const CATEGORIES = ["체험", "먹거리", "기타"];
const queuePolicies = new Map();
const booths = {
  "tteok-23": {
    id: "tteok-23", name: "2학년 3반 떡볶이", floor: 3, roomId: "c2-3", category: "먹거리", visible: true, managerUids: ["me"],
    description: "국물 떡볶이와 순대를 팔아요", shortcutUrl: "", acceptIssuedQr: true, onsiteQrEnabled: true,
    products: [
      { name: "떡볶이", price: 3000, description: "매콤달콤 1인분", optionGroups: [
        { name: "맵기", multi: false, required: true, options: [{ name: "순한맛", extra: 0 }, { name: "보통맛", extra: 0 }, { name: "매운맛", extra: 0 }] },
        { name: "토핑 추가", multi: true, required: false, options: [{ name: "치즈", extra: 500 }, { name: "삶은 달걀", extra: 500 }, { name: "어묵", extra: 300 }] },
      ] },
      { name: "순대", price: 3500, description: "" },
      { name: "어묵", price: 1000, description: "2꼬치", soldOut: true },
      { name: "음료", price: 1500, description: "" },
    ],
  },
  "cafe-11": {
    id: "cafe-11", name: "1학년 1반 카페", floor: 2, roomId: "c1-1", category: "먹거리", visible: false, managerUids: [],
    description: "", shortcutUrl: "", acceptIssuedQr: true, onsiteQrEnabled: true,
    products: [{ name: "아이스티", price: 1500, description: "" }],
  },
};
const names = ["이서연", "박도윤", "최지우", "정하준", "윤서윤", "한지호", "오예린", "신우진", "임채원", "조민서", "배시우", "홍다인"];
const menus = ["떡볶이 2", "순대 1", "떡볶이 1 · 음료 1", "튀김 세트", "떡볶이 1"];
const queues = {
  "tteok-23": [
    ...names.map((name, i) => ({ id: `q${i + 1}`, number: 12 + i, name, menu: menus[i % menus.length], status: i === 0 ? "ready" : i === 1 ? "preparing" : "waiting", source: i < 2 ? "onsite" : "boothReservation" })),
    { id: "h1", number: 9, name: "강서아", menu: "떡볶이 1", status: "held", source: "boothReservation" },
    { id: "n1", number: 7, name: "문태윤", menu: "순대 1", status: "no_show", source: "boothReservation", missedAt: Date.now() - 20000 },
    { id: "n2", number: 5, name: "서하은", menu: "떡볶이 2", status: "no_show", source: "boothReservation", missedAt: Date.now() - 300000 },
  ],
};
const councilQueue = [
  { id: "r3", number: 3, reservationNo: "council-0003", name: "김민준", menu: "떡볶이", status: "ready" },
  { id: "r4", number: 4, reservationNo: "council-0004", name: "이서연", menu: "타코야끼", status: "preparing" },
  { id: "r5", number: 5, reservationNo: "council-0005", name: "최지우", menu: "오뎅", status: "waiting" },
  { id: "r2", number: 2, reservationNo: "council-0002", name: "정하준", menu: "오뎅", status: "held" },
];
const councilHistory = [];
const sales = {
  "tteok-23": [
    { id: "s1", type: "payment", amount: 6000, memo: "떡볶이 2" },
    { id: "s2", type: "payment", amount: 3500, memo: "순대 1" },
    { id: "s3", type: "refund", amount: 3000, memo: "떡볶이 1 환불" },
    { id: "s4", type: "payment", amount: 4500, memo: "떡볶이 1 · 음료 1" },
  ],
};
let councilQr = true;
let councilIntro = "";
const fail = (message) => Object.assign(new Error(message), { code: "functions/permission-denied" });
const inBoothMode = () => ["booth_rep", "admin1"].includes(ROLE) && new URLSearchParams(location.search).get("mode") === "booth";
export const MOCK_BOOTH_SESSION = inBoothMode() ? { boothId: "tteok-23", authTime: 1 } : null;
const scopeOf = (boothId) => (ROLE === "admin1" ? "admin" : ROLE === "booth_rep" && inBoothMode() && boothId === "tteok-23" ? "manager" : ["support","council"].includes(ROLE) && boothId === "council" ? "worker" : null);
const view = (b) => ({ ...b, products: b.products.map((p) => ({ ...p })) });
const nextOf = { waiting: "picked_up", preparing: "ready", ready: "picked_up" };

// 내 대기 현황(개인 화면)에 보이는 예약. ?waits=none 이면 빈 화면을 본다.
const ownRows = [
  { id: "c1", boothId: "council", booth: "학생회 먹거리 부스", number: "council-0017", menu: "떡볶이", ahead: 3, status: "waiting" },
  { id: "w1", boothId: "tteok-23", booth: "2학년 3반 떡볶이", number: 14, menu: "떡볶이 1 · 음료 1", ahead: 0, status: "waiting", location: "3층" },
  { id: "w2", boothId: "cafe-11", booth: "1학년 1반 카페", number: 8, menu: "아이스티", ahead: 5, status: "waiting", location: "2층", free: true },
  { id: "w3", boothId: "haunted-22", booth: "2학년 2반 귀신의 집", number: 21, status: "ready", ahead: 0, location: "3층" },
  { id: "o1", boothId: "tteok-23", booth: "2학년 3반 떡볶이", menu: "순대 1", shopId: "shop-tteok", status: "payment_pending" },
  { id: "d1", boothId: "cafe-11", booth: "1학년 1반 카페", number: 3, status: "picked_up" },
];

function festivalDesk({ action, boothId, ...input }) {
  if (action === "own") return { rows: new URLSearchParams(location.search).get("waits") === "none" ? [] : ownRows.filter((r) => r.status !== "cancelled") };
  if (action === "cancelFree" || action === "cancelPending") { const row = ownRows.find((r) => r.id === input.rowId); if (row) row.status = "cancelled"; return {}; }
  if (action === "choices") return { booths: ROLE === "admin1" ? Object.values(booths).map(({ id, name }) => ({ id, name })) : ROLE === "booth_rep" ? [{ id: "tteok-23", name: booths["tteok-23"].name }] : [] };
  if (action === "challenge" || action === "leave") return {};
  if (action === "enter") { location.search = `?role=${ROLE}&mode=booth`; return {}; }
  if (!scopeOf(boothId)) throw fail("이 작업을 할 권한이 없습니다.");
  if (action === "setQueueSettings") {
    queuePolicies.set(boothId,{...queuePolicies.get(boothId),...input});
    return input;
  }
  if (action === "setBoothMode") {
    const { mode, minutes } = input;
    const setQr = (on) => { if (boothId === "council") councilQr = on; else booths[boothId].onsiteQrEnabled = on; };
    if (mode !== "rest") { setQr(mode !== "book"); queuePolicies.set(boothId,{...queuePolicies.get(boothId),reservationEnabled:mode !== "onsite"}); }
    const breakUntil = mode === "rest" ? Date.now() + minutes * 60000 : 0;
    if (boothId !== "council") Object.assign(booths[boothId], { breakActive: false, breakUntil });
    return { enabled: boothId === "council" ? councilQr : booths[boothId].onsiteQrEnabled !== false, reservationEnabled: queuePolicies.get(boothId)?.reservationEnabled !== false, breakUntil };
  }
  if (action === "cancelOnsiteOrder") return {status:"cancelled"};
  if (action === "onsiteQrSettings") return { ...queuePolicies.get(boothId), enabled: boothId === "council" ? councilQr : booths[boothId].onsiteQrEnabled !== false };
  if (action === "setOnsiteQrEnabled") { if (boothId === "council") councilQr = input.enabled; else booths[boothId].onsiteQrEnabled = input.enabled; return { enabled: input.enabled }; }
  if (action === "queue") {
    if (boothId === "council") return { rows: councilQueue.filter((r) => r.status !== "picked_up").sort((a, b) => a.number - b.number) };
    let active = 0;
    return { rows: [...(queues[boothId] || [])].sort((a, b) => a.number - b.number).map((r) => {
      const eligible = ["waiting", "preparing", "ready"].includes(r.status) && ++active <= 10;
      const held = r.status === "held";
      const grace = r.status === "no_show" && Date.now() - r.missedAt <= 60000;
      const undo = r.undo && Date.now() - r.handledAt <= 600000 ? { handledAt: r.handledAt, previous: r.undo.status } : {};
      return { ...r, undo: undefined, ...undo, onsite:r.source === "onsite", next: held || grace ? "picked_up" : eligible ? nextOf[r.status] : null, alternatives: scopeOf(boothId) === "worker" ? [] : held ? ["no_show"] : eligible ? ["held", "no_show"] : [] };
    }) };
  }
  if (action === "advance") { const row = queues[boothId].find((r) => r.id === input.rowId); row.undo = { status: row.status, missedAt: row.missedAt || null }; row.handledAt = Date.now(); row.status = input.next; if (input.next === "no_show") row.missedAt = Date.now(); return {}; }
  if (action === "undo") {
    const row = queues[boothId].find((r) => r.id === input.rowId);
    if (!row?.undo || row.status !== input.status) throw Object.assign(new Error("이미 바뀐 예약이에요. 새로고침하세요."), { code: "functions/failed-precondition" });
    Object.assign(row, { status: row.undo.status, missedAt: row.undo.missedAt, undo: null, handledAt: null });
    return {};
  }
  if (action === "products") return { products: booths[boothId].products };
  if (action === "stock") { booths[boothId].products[input.index].soldOut = input.soldOut; return {}; }
  if (action === "rest") { Object.assign(booths[boothId], { breakActive: false, breakUntil: Date.now() + input.minutes * 60000 }); return {}; }
  if (action === "order") return { orderId: "mockOrder0000001", shopId: "mockShop00000001" };
  if (action === "refundInbox") return {rows:[]};
  if (action === "sales") { const rows = sales[boothId] || []; const from=input.after ? rows.findIndex(r=>r.id===input.after)+1 : 0; return { rows:rows.slice(from,from+15),count:rows.filter(r=>r.type==='payment').length,next:rows.length>from+15 ? rows[from+14].id:null, balance: rows.reduce((sum, r) => sum + (r.type === "refund" ? -r.amount : r.amount), 0) }; }
  if (action === "refund") { const row = sales[boothId].find((r) => r.id === input.saleId); if(row.refundStatus==='approved') return {status:'already_refunded'}; row.refundStatus='approved'; sales[boothId].push({ id: `s${Date.now()}`, type: "refund", amount: row.amount, memo: `${row.memo} 환불` }); return {status:"refunded"}; }
  return {};
}

export const BOOTH_HANDLERS = {
  festivalDesk,
  listManagedFestivalBooths: ({includeArchived} = {}) => {
    if (ROLE === "admin1") return { admin: true, categories: CATEGORIES, booths: Object.values(booths).filter(b => includeArchived || !b.archived).map(view) };
    if (inBoothMode()) return { admin: false, categories: CATEGORIES, booths: [view(booths["tteok-23"])] };
    // 축준위·학생회는 부스 모드 없이 학생회 부스만 관리한다.
    if (["support", "council"].includes(ROLE)) return { admin: false, categories: CATEGORIES, booths: Object.values(booths).filter(b => b.id.startsWith("council-") && !b.archived).map(view) };
    throw fail("부스 담당자 모드가 필요합니다.");
  },
  listFestivalBooths: () => ({ festivalName: "복성페이", categories: CATEGORIES, booths: Object.values(booths).filter((b) => b.visible).map(view) }),
  // 관리 > 부스 담당자 지정: 기존 부스에 담당자를 붙이거나 떼고, 빈 장소면 부스를 새로 만든다.
  setFestivalBoothManager: ({ boothId, uid, assigned, location }) => {
    let id = boothId;
    if (!id && assigned && location) {
      id = "booth-" + roomCodes[location.floor + "/" + location.roomId];
      booths[id] ??= { id, name: location.name, floor: location.floor, roomId: location.roomId, category: "기타", visible: false, managerUids: [], products: [] };
    }
    const booth = booths[id];
    if (!booth) throw fail("부스를 찾을 수 없습니다.");
    booth.managerUids = assigned ? [...new Set([...(booth.managerUids || []), uid])] : (booth.managerUids || []).filter((v) => v !== uid);
    return { ok: true, boothId: id };
  },
  saveFestivalBooth: (input) => {
    if (["delete","archive"].includes(input.action)) {
      if (ROLE !== "admin1" || !booths[input.id] || /^council(?:-|$)/.test(input.id)) throw fail("삭제할 수 없는 부스입니다.");
      if (input.action === "archive") Object.assign(booths[input.id],{archived:true,visible:false,managerUids:[]});
      else delete booths[input.id];
      return {ok:true};
    }
    const newGym = !input.id && input.floor === 3 && input.roomId === 'gym';
    if (!input.id && !newGym && Object.values(booths).some((b) => b.floor === input.floor && b.roomId === input.roomId)) {
      throw Object.assign(new Error("이 장소에 이미 부스가 있습니다."), { code: "functions/already-exists" });
    }
    let id = input.id;
    if (newGym) {
      const previous = Object.values(booths).find(b => input.creationKey && b.creationKey === input.creationKey);
      if (previous) return {ok:true, boothId:previous.id};
      let number = 1;
      while (booths['booth-3200-gym-'+String(number).padStart(2,'0')]) number++;
      if (number > 99) throw new Error("체육관 부스 번호 01~99가 모두 사용되었습니다.");
      id = 'booth-3200-gym-'+String(number).padStart(2,'0');
    }
    id ||= "booth-" + roomCodes[input.floor + "/" + input.roomId];
    booths[id] = { ...(booths[id] || { managerUids: [], onsiteQrEnabled: true }), ...input, id };
    return { ok: true, boothId: id };
  },
  getPublicSettings: () => ({
    description: councilIntro, pause: null, waitingTeams: 3, eventName: "복성고 축제", serviceName: "학생회 먹거리 부스",
    menus: [
      { id: "tteokbokki", name: "떡볶이", price: 3000, description: "매콤달콤한 떡볶이 1인분", emoji: "🌶️", paused: null },
      { id: "odeng", name: "오뎅", price: 1000, description: "따끈한 국물 오뎅 2꼬치", emoji: "🍢", paused: null },
    ],
  }),
  manageBooth: ({ action, description }) => { if (action === "description") councilIntro = description.trim(); return { ok: true }; },
  issueCouncilOnsiteOrder: () => ({ orderId: "mockCouncil00001", shopId: "mockShop00000001" }),
  staffAction: ({ reservationId, action }) => {
    const row = councilQueue.find((r) => r.id === reservationId);
    if (row) {
      const previous = { status: row.status, missedAt: row.missedAt };
      row.status = { pickup: "picked_up", hold: "held", no_show: "no_show" }[action]; if (action === "no_show") row.missedAt = Date.now();
      councilHistory.forEach((h) => { if (h.reservationId === row.id) h.undoable = false; });
      councilHistory.unshift({ id: `e${Date.now()}`, type: action, reservationId: row.id, reservationNo: row.reservationNo, occurredAt: Date.now(), actorNameSnapshot: "김도영", undoable: action !== "pickup", previous });
    }
    return {};
  },
  recentReservationHistory: () => ({ rows: councilHistory.map(({ previous, ...h }) => h) }),
  undoReservationEvent: ({ eventId }) => {
    const event = councilHistory.find((h) => h.id === eventId && h.undoable);
    if (!event) throw Object.assign(new Error("가장 최근 상태 변경 기록만 되돌릴 수 있습니다."), { code: "functions/failed-precondition" });
    Object.assign(councilQueue.find((r) => r.id === event.reservationId), event.previous);
    event.undoable = false;
    councilHistory.unshift({ id: `e${Date.now()}`, type: "undo", reservationId: event.reservationId, reservationNo: event.reservationNo, occurredAt: Date.now(), actorNameSnapshot: "김도영", undoable: false });
    return { ok: true };
  },
};

// 미리보기 모드 전용: 학생회 먹거리 부스 예약(reservation/)·부스 지도(festival/)가 부르는 Firebase를 대신하는 가짜 서버.
// 상태는 이 탭의 sessionStorage에 저장돼 화면을 옮겨도 이어진다. 화면 아래 '초기화'로 처음 상태로 되돌린다.
import { ROLE as bankRole, STAFF_ROLE } from "./role.js";
import { MOCK_BOOTH_SESSION } from "../booth.js";

const KEY = "dev-mock-public-backend-v1";
const now = () => Date.now();
const ago = (minutes) => new Date(now() - minutes * 60000).toISOString();
const later = (minutes) => new Date(now() + minutes * 60000).toISOString();

// 등급은 은행 미리보기와 함께 쓴다(role.js). admin: 관리자, staff: 축준위, member: 부스 담당자, out: 로그인 안 함
export const ROLE = STAFF_ROLE;
// 실제 SDK는 로그인 상태를 sessionStorage에 남긴다. 미리보기 등급에 맞춰 같은 흔적을 만든다(예약 첫 화면의 운영실 버튼이 이 값을 본다).
const AUTH_KEY = "firebase:authUser:mock:[DEFAULT]";
if (ROLE !== "out" && sessionStorage.getItem("dev-mock-public-signed-out") !== "1") sessionStorage.setItem(AUTH_KEY, "1");
else sessionStorage.removeItem(AUTH_KEY);

const reservation = (n, studentId, name, items, status, extra = {}) => {
  const menuPrice = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return {
    id: `council-${String(n).padStart(4, "0")}`, reservationNo: `council-${String(n).padStart(4, "0")}`, studentIdNormalized: studentId, studentName: name,
    items: items.map((item) => ({ ...item, subtotal: item.price * item.quantity })), menuName: items.map((item) => item.name).join(", "),
    menuPrice, itemCount: items.length, currentStatus: status, queueOrder: n, holdCount: 0, paymentMethod: "points",
    paymentStatus: "paid", paymentTransactionId: `t${n}`, customerToken: `token-${n}`, recoveryCode: `MOCK${String(n).padStart(4, "0")}AAAABBBB`.slice(0, 16),
    createdAt: ago(60 - n * 4), ...extra,
  };
};
const TTEOK = { menuId: "tteokbokki", name: "떡볶이", price: 3000 };
const TEST1 = { menuId: "odeng", name: "오뎅", price: 1000 };
const TEST2 = { menuId: "takoyaki", name: "타코야끼", price: 3000 };

function initialState() {
  return {
    seq: 17, eventSeq: 4,
    settings: {
      eventName: "2026 복성고 학술문화제", serviceName: "학생회 먹거리 부스", notice: "점심시간에는 대기가 길 수 있어요.",
      acceptingReservations: true, breakActive: false, breakReason: "", breakPlannedEndAt: null,
      reservationStartAt: ago(120), reservationEndAt: later(240), noShowGraceSeconds: 60, noShowListSeconds: 600, maxHoldCount: 2,
    },
    reservations: [
      reservation(1, "1312", "김복성", [{ ...TTEOK, quantity: 2 }], "picked_up", { pickupAt: ago(30) }),
      reservation(2, "2105", "이서연", [{ ...TEST1, quantity: 1 }], "cancelled", { cancelMemo: "본인 취소" }),
      reservation(3, "2211", "박도윤", [{ ...TTEOK, quantity: 1 }, { ...TEST2, quantity: 1 }], "ready", { cookingStartedAt: ago(8), cookingCompletedAt: ago(1) }),
      reservation(4, "3108", "최하린", [{ ...TEST2, quantity: 1 }], "preparing", { cookingStartedAt: ago(4) }),
      reservation(5, "1225", "정민준", [{ ...TTEOK, quantity: 3 }], "waiting", { paymentMethod: "onsite", paymentStatus: "unpaid", paymentTransactionId: null }),
      reservation(6, "2317", "김도영", [{ ...TEST1, quantity: 2 }], "waiting"),
      reservation(7, "3214", "윤지아", [{ ...TTEOK, quantity: 1 }], "held", { holdCount: 1 }),
      reservation(8, "1101", "한예준", [{ ...TEST1, quantity: 1 }], "no_show", { missedAt: ago(12) }),
      // 대기열이 10팀을 넘을 때의 화면을 보려고 대기 팀을 더 둔다.
      reservation(9, "1404", "오하은", [{ ...TTEOK, quantity: 1 }], "waiting"),
      reservation(10, "2509", "서지호", [{ ...TEST1, quantity: 2 }], "waiting"),
      reservation(11, "3302", "강유나", [{ ...TEST2, quantity: 1 }, { ...TEST1, quantity: 1 }], "waiting"),
      reservation(12, "1611", "임태윤", [{ ...TTEOK, quantity: 1 }], "waiting"),
      reservation(13, "2720", "신채원", [{ ...TEST1, quantity: 2 }], "waiting"),
      reservation(14, "3815", "조현우", [{ ...TEST2, quantity: 1 }, { ...TEST1, quantity: 1 }], "waiting"),
      reservation(15, "10918", "배수아", [{ ...TTEOK, quantity: 1 }], "waiting"),
      reservation(16, "21002", "홍시우", [{ ...TEST1, quantity: 2 }], "waiting"),
    ],
    events: [
      { id: "e1", eventNo: "H-001", reservationNo: "council-0001", type: "pickup", occurredAt: ago(30), actorNameSnapshot: "학생회 조리팀", undoable: false },
      { id: "e2", eventNo: "H-002", reservationNo: "council-0008", type: "no_show", occurredAt: ago(12), actorNameSnapshot: "학생회 조리팀", undoable: false },
      { id: "e3", eventNo: "H-003", reservationNo: "council-0004", type: "cooking_start", occurredAt: ago(4), actorNameSnapshot: "학생회 조리팀", undoable: true, reservationId: "council-0004", previousStatus: "waiting" },
    ],
    staff: [
      { id: "s1", name: "학생회장", email: "president@example.com", role: "admin", active: true },
      { id: "s2", name: "학생회 조리팀", email: "cook@example.com", role: "staff", active: true },
      { id: "s3", name: "회계부", email: "finance@example.com", role: "member", active: false },
    ],
    booths: [
      { id: "tteok-23", name: "2학년 3반 떡볶이", floor: 1, roomId: "av", visible: true, breakActive: false, description: "매콤달콤 떡볶이와 어묵을 팝니다.", products: [{ name: "떡볶이", price: 3000, description: "1인분", optionGroups: [
        { name: "맵기", multi: false, required: true, options: [{ name: "순한맛", extra: 0 }, { name: "보통맛", extra: 0 }, { name: "매운맛", extra: 0 }] },
        { name: "토핑 추가", multi: true, required: false, options: [{ name: "치즈", extra: 500 }, { name: "삶은 달걀", extra: 500 }, { name: "어묵", extra: 300 }] },
      ] }, { name: "어묵", price: 1000, description: "2꼬치" }], managerUids: ["mock-member"] },
      { id: "escape", name: "과학동아리 방탈출", floor: 1, roomId: "steam", visible: true, breakActive: true, description: "10분 안에 탈출하세요.", products: [{ name: "참가권", price: 2000, description: "" }], managerUids: [] },
      { id: "photo", name: "포토존", floor: 1, roomId: "club1", visible: true, breakActive: false, description: "즉석 사진 인화", products: [], managerUids: [] },
      { id: "cafe-11", name: "1학년 1반 카페", floor: 2, roomId: "c1-1", visible: true, breakActive: false, description: "", products: [{ name: "아이스티", price: 1500, description: "" }], managerUids: [] },
      { id: "slush", name: "1학년 4반 슬러시", floor: 2, roomId: "c1-4", visible: true, breakActive: false, description: "", products: [{ name: "슬러시", price: 1500, description: "" }], managerUids: [] },
      { id: "concert", name: "밴드부 공연", floor: 1, roomId: "multi-bokseong", visible: true, breakActive: false, description: "오후 2시 공연", products: [], managerUids: [] },
      { id: "game-31", name: "3학년 1반 게임존", floor: 4, roomId: "c3-1", visible: true, breakActive: false, description: "", products: [{ name: "게임 1판", price: 1000, description: "" }], managerUids: [] },
      { id: "gallery", name: "미술부 전시", floor: 3, roomId: "fusion", visible: true, breakActive: false, description: "", products: [], managerUids: [] },
      { id: "draft", name: "준비 중인 부스", floor: 4, roomId: "phys", visible: false, breakActive: false, description: "", products: [], managerUids: [] },
    ],
  };
}

export function load() {
  try { const value = JSON.parse(sessionStorage.getItem(KEY)); if (value?.settings) return value; } catch { /* 처음 상태로 */ }
  return initialState();
}
const listeners = new Set();
export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
function save(state) { sessionStorage.setItem(KEY, JSON.stringify(state)); listeners.forEach((listener) => listener(state)); }
export function reset() { sessionStorage.removeItem(KEY); }

const ACTIVE = ["waiting", "called", "held", "preparing", "ready"];
const fail = (code, message) => Object.assign(new Error(message), { code: `functions/${code}` });
// 보류(held) 팀은 줄에서 빠져 따로 모인다(실제 서버와 같음).
const activeQueue = (state) => state.reservations.filter((item) => ACTIVE.includes(item.currentStatus) && item.currentStatus !== "held").sort((a, b) => a.queueOrder - b.queueOrder);
function withTeamsAhead(state, item) {
  const index = activeQueue(state).findIndex((other) => other.id === item.id);
  const { customerToken, recoveryCode, ...rest } = item;
  return { ...rest, teamsAhead: index < 0 ? null : index, paidWithPoints: item.paymentStatus === "paid" && Boolean(item.paymentTransactionId) };
}
function addEvent(state, type, item, extra = {}) {
  state.eventSeq += 1;
  state.events.unshift({ id: `e${state.eventSeq}`, eventNo: `H-${String(state.eventSeq).padStart(3, "0")}`, reservationNo: item?.reservationNo || "", type, occurredAt: new Date().toISOString(), actorNameSnapshot: ROLE === "admin" ? "학생회장" : "학생회 조리팀", undoable: false, ...extra });
}
const festivalCategories = ['체험', '먹거리', '기타'];
const mockBoothCategory = booth => ({
  ...booth,
  category:booth.category === '게임' ? '체험' : booth.category === '전시' ? '기타' : festivalCategories.includes(booth.category) ? booth.category : '기타',
});
const profile = () => ({ uid: `mock-${ROLE}`, name: ROLE === "admin" ? "학생회장" : ROLE === "staff" ? "학생회 조리팀" : "부스 담당자", email: `${ROLE}@example.com`, role: ROLE, active: true, absoluteAdmin: false });
const needAdmin = () => { if (ROLE !== "admin") throw fail("permission-denied", "관리자만 할 수 있습니다."); };
const needStaff = () => { if (!["admin", "staff"].includes(ROLE)) throw fail("permission-denied", "직원 계정이 아닙니다."); };

const handlers = {
  getPublicSettings(_input, state) {
    const s = state.settings;
    const pauses = mockActivePauses(s.pauses);
    const pub = (p) => p ? { reason: p.reason, label: p.reason === "other" ? p.note : PAUSE_LABELS[p.reason], until: p.until } : null;
    return { ...s, acceptingNow: s.acceptingReservations && !s.breakActive && !pauses.all, waitingTeams: activeQueue(state).length,
      pause: pub(pauses.all), breakActive: Boolean(pauses.all) || s.breakActive, breakReason: pauses.all ? pub(pauses.all).label : s.breakReason, breakPlannedEndAt: pauses.all ? pauses.all.until : s.breakPlannedEndAt,
      menus: MENUS.filter((m) => m.available !== false).map(({ id, name, price, description, emoji }) => ({ id, name, price, description, emoji, paused: pub(pauses[id]) })) };
  },
  createReservation({ items = [], studentId = "2317", studentName = "김도영", customerToken, paymentMethod }, state) {
    if (!state.settings.acceptingReservations) throw fail("failed-precondition", "현재 새 예약 접수가 중지되었습니다.");
    state.seq += 1;
    const order = items.map((item) => { const menu = MENUS.find((m) => m.id === item.menuId) || {}; return { menuId: item.menuId, name: menu.name || item.menuId, price: Number(menu.price || 0), quantity: Number(item.quantity) }; });
    const created = reservation(state.seq, String(studentId).trim(), studentName, order,
      paymentMethod === "onsite" ? "waiting" : "payment_pending", { customerToken, paymentMethod: paymentMethod === "onsite" ? "onsite" : "points", paymentStatus: "unpaid", paymentTransactionId: null, createdAt: new Date().toISOString() });
    state.reservations.push(created); addEvent(state, "apply", created);
    return { reservation: withTeamsAhead(state, created), recoveryCode: created.recoveryCode };
  },
  startReservationPayment({ reservationId }, state) {
    const item = state.reservations.find((r) => r.id === reservationId); if (!item) throw fail("not-found", "예약이 없습니다.");
    // 실제로는 복성페이 결제 화면으로 이동한다. 미리보기에서는 결제가 바로 끝난 것으로 본다.
    Object.assign(item, { currentStatus: "waiting", paymentStatus: "paid", paymentTransactionId: `t${item.id}` });
    return { paymentUrl: "./index.html" };
  },
  getCustomerReservation({ reservationId, customerToken }, state) {
    const item = state.reservations.find((r) => r.id === reservationId && r.customerToken === customerToken);
    if (!item) throw fail("not-found", "예약을 찾을 수 없습니다.");
    return { reservation: withTeamsAhead(state, item) };
  },
  lookupReservation({ studentId = "", studentName = "", recoveryCode = "" }, state) {
    const code = String(recoveryCode).replace(/[\s-]/g, "").toUpperCase();
    const found = state.reservations.filter((r) => r.studentName === String(studentName).trim() && r.studentIdNormalized === String(studentId).trim() && r.recoveryCode === code);
    if (!found.length) throw fail("not-found", "일치하는 예약이 없습니다. 미리보기 예시: 학번 2317 · 이름 김도영 · 코드 MOCK-0006-AAAA-BBBB");
    const list = found.map((item) => withTeamsAhead(state, item));
    return { reservation: list[list.length - 1], reservations: list };
  },
  cancelOwnReservation({ reservationId }, state) {
    const item = state.reservations.find((r) => r.id === reservationId); if (!item) throw fail("not-found", "예약이 없습니다.");
    Object.assign(item, { currentStatus: "cancelled", cancelMemo: "본인 취소" }); addEvent(state, "cancel", item);
    return {};
  },
  registerNotificationDevice() { return {}; },
  getMemberSession() { return {profile:{...profile(),studentId:'2315',canReserve:!MOCK_BOOTH_SESSION && ['member','teacher','admin1','support','council','booth_rep'].includes(bankRole)}}; },
  recentReservationHistory(_, state) { needAdmin(); return { rows: state.events.slice(0, 50) }; },
  // 실제 서버(getProfile(request, "admin"))처럼 예약 운영실 세션은 관리자만 연다. 축준위는 은행 설정 화면의 현장 수령 처리만 한다.
  getStaffSession() { needStaff(); return { profile: profile() }; },
  staffAction({ reservationId, action }, state) {
    needStaff();
    if (action === "cancel") needAdmin();
    const item = state.reservations.find((r) => r.id === reservationId); if (!item) throw fail("not-found", "예약이 없습니다.");
    const previousStatus = item.currentStatus;
    const line = activeQueue(state);
    if (["pickup", "no_show", "hold"].includes(action) && line.includes(item) && line.indexOf(item) >= 10) throw fail("failed-precondition", "앞 10팀 안에 든 예약만 처리할 수 있습니다.");
    if (action === "cancel" && item.paymentStatus === "paid") throw fail("failed-precondition", "결제 완료 예약은 환불 확인이 필요해 온라인에서 취소할 수 없습니다.");
    if (action === "pickup") Object.assign(item, { currentStatus: "picked_up", pickupAt: new Date().toISOString() });
    else if (action === "no_show") Object.assign(item, { currentStatus: "no_show", missedAt: new Date().toISOString() });
    else if (action === "cancel") Object.assign(item, { currentStatus: "cancelled", cancelMemo: "관리자 취소" });
    else if (action === "hold") Object.assign(item, { currentStatus: "held", holdCount: (item.holdCount || 0) + 1 });
    else throw fail("invalid-argument", "지원하지 않는 처리입니다.");
    addEvent(state, action, item, { undoable: true, reservationId: item.id, previousStatus });
    return {};
  },
  undoReservationEvent({ eventId }, state) {
    needAdmin();
    const event = state.events.find((e) => e.id === eventId); const item = state.reservations.find((r) => r.id === event?.reservationId);
    if (!event?.undoable || !item) throw fail("failed-precondition", "되돌릴 수 없는 기록입니다.");
    item.currentStatus = event.previousStatus; event.undoable = false; addEvent(state, "undo", item);
    return {};
  },
  manageBooth({ action, notice, description, targets = [], reason, note = "", minutes = null, target }, state) {
    needAdmin();
    const s = state.settings;
    if (action === "description") { s.description = String(description || "").trim(); return {}; }
    if (action === "notice") { s.notice = String(notice || "").trim().slice(0, 100); return {}; }
    const pauses = mockActivePauses(s.pauses);
    if (action === "pause") {
      if (!targets.length) throw fail("invalid-argument", "중지할 대상을 골라 주세요.");
      if (reason === "other" && !String(note).trim()) throw fail("invalid-argument", "기타 사유를 입력해 주세요.");
      targets.forEach((t) => { pauses[t] = { reason, note: reason === "other" ? String(note).trim() : "", until: minutes === null ? null : later(Number(minutes)) }; });
    } else if (!pauses[target] && !(action === "resume" && target === "all" && !s.acceptingReservations)) throw fail("failed-precondition", "이미 다시 열렸거나 중지 중이 아닙니다.");
    else if (action === "resume") { delete pauses[target]; if (target === "all") s.acceptingReservations = true; }
    else if (action === "extend") pauses[target].until = new Date(Math.max(Date.now(), Date.parse(pauses[target].until)) + (Number(minutes) || 5) * 60000).toISOString();
    s.pauses = pauses;
    return {};
  },
  updateSettings({ operationId, ...values }, state) { needAdmin(); Object.assign(state.settings, values); return {}; },
  exportCsv({ type }, state) {
    needStaff();
    const rows = [["예약번호", "학번", "이름", "주문", "상태"], ...state.reservations.map((r) => [r.reservationNo, r.studentIdNormalized, r.studentName, r.menuName, r.currentStatus])];
    return { filename: `mock-${type || "all"}.csv`, content: rows.map((row) => row.join(",")).join("\n") };
  },
  listFestivalBooths(_input, state) { return { festivalName: "복성페이", categories: festivalCategories, booths: state.booths.filter((b) => b.visible).map(mockBoothCategory) }; },
  listManagedFestivalBooths(_input, state) {
    if (ROLE === "out") throw fail("unauthenticated", "로그인이 필요합니다.");
    return ROLE === "admin" ? { admin: true, categories: festivalCategories, booths: state.booths.map(mockBoothCategory) } : { admin: false, categories: festivalCategories, booths: state.booths.filter((b) => b.managerUids.includes("mock-member")).map(mockBoothCategory) };
  },
  // 부스 예약 화면(reserve.html?booth=...)이 부르는 festivalDesk 일부만 흉내 낸다.
  festivalDesk({ action, boothId }, state) {
    const booth = state.booths.find((b) => b.id === boothId);
    if (!booth) throw fail("not-found", "부스를 찾을 수 없습니다.");
    if (action === "catalog") return { boothName: booth.name, acceptingNow: !booth.breakActive,
      menus: booth.products.map((p, index) => ({ id: String(index), productId: `p${index}`, name: p.name, price: p.price, description: p.description || "", optionGroups: p.optionGroups || [], paused: null })) };
    if (action === "reserve") return { orderId: "mockOrder0000001", shopId: "mockShop00000001", expiresAt: Date.now() + 300000 };
    throw fail("unimplemented", "미리보기에서 지원하지 않는 기능입니다.");
  },
  saveFestivalBooth(input, state) {
    if (ROLE === "out") throw fail("unauthenticated", "로그인이 필요합니다.");
    const index = state.booths.findIndex((b) => b.id === input.id);
    if (index < 0 && ROLE !== "admin") throw fail("permission-denied", "부스 등록은 관리자만 할 수 있습니다.");
    const booth = { ...(state.booths[index] || { managerUids: [] }), ...input };
    if (index < 0) state.booths.push(booth); else state.booths[index] = booth;
    return { booth };
  },
};

// 메뉴는 실제 화면과 같은 reservation/js/menu.js에서 읽는다(public 파일이라 빌드를 거치지 않고 브라우저가 직접 받는다).
let MENUS = [];
const PAUSE_LABELS = { sold_out: "재료 소진", break: "쉬는 시간", staff_change: "인원 교체", other: "기타" };
function mockActivePauses(pauses) {
  return Object.fromEntries(Object.entries(pauses || {}).filter(([, p]) => p && (p.until === null || Date.parse(p.until) > Date.now())));
}
const menuReady = location.pathname.includes("/guide/") ? Promise.resolve() : import(/* @vite-ignore */ `${location.pathname.split("/reservation/")[0].split("/festival/")[0]}/reservation/js/menu.js`)
  .then((module) => { MENUS = module.MENU_ITEMS || []; }).catch(() => {});

export async function call(name, input = {}) {
  await menuReady;
  await new Promise((resolve) => setTimeout(resolve, 150));
  const handler = handlers[name];
  if (!handler) throw fail("unimplemented", `미리보기에 없는 기능입니다: ${name}`);
  const state = load();
  const data = handler(structuredClone(input ?? {}), state);
  save(state);
  return { data: structuredClone(data) };
}

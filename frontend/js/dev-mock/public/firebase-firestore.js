// 미리보기 모드: 직원·관리자 화면이 구독하는 Firestore를 backend.js의 상태로 흉내 낸다.
import { load, subscribe, ROLE } from "./backend.js";
import { ROLE as bankRole } from "./role.js";
import { MOCK_BOOTH_SESSION } from "../booth.js";

const timestamp = (iso) => { const date = new Date(iso); return { toDate: () => date, toMillis: () => date.getTime(), seconds: Math.floor(date.getTime() / 1000) }; };
const withTimestamps = (value) => Object.fromEntries(Object.entries(value).map(([key, field]) => [key, /At$/.test(key) && typeof field === "string" ? timestamp(field) : field]));
const COLLECTIONS = {
  "reservation/council/tickets": (state) => state.reservations,
  reservationEvents: (state) => state.events,
  staffProfiles: (state) => state.staff,
};

export const getFirestore = () => ({});
export const doc = (_db, ...path) => ({ kind: "doc", path: path.join("/") });
export const collection = (_db, name) => ({ kind: "collection", name });
export const where = (field, op, value) => ({ type: "where", field, op, value });
export const orderBy = (field, direction = "asc") => ({ type: "orderBy", field, direction });
export const limit = (count) => ({ type: "limit", count });
export const query = (ref, ...constraints) => ({ ...ref, constraints });

const sortValue = (value) => (typeof value === "string" && /At$/.test(value) ? value : value);
function snapshotOf(ref, state) {
  if (ref.kind === "doc") {
    let data = ref.path === "reservation/council/settings/event" ? state.settings : null;
    if (ref.path === 'users/mock-' + ROLE) data = { status: 'active', name: '김도영', role: { admin: 'admin1', staff: 'admin2', member: 'booth_rep' }[ROLE], ...(ROLE === 'staff' ? { workBooth: 'council' } : {}) };
    if (location.pathname.includes("/festival/") || location.pathname.includes("/reservation/") || location.pathname.includes("/guide/")) {
      if (ref.path === "info/site") data = { systemOpen: true };
      if (ref.path === "users/mock-" + ROLE) data = { ...data, role: bankRole, boothSession: MOCK_BOOTH_SESSION };
    }
    return { metadata: { fromCache: false }, exists: () => Boolean(data), data: () => (data ? withTimestamps(data) : undefined), id: ref.path.split("/").pop() };
  }
  let rows = [...(COLLECTIONS[ref.name]?.(state) || [])];
  for (const c of ref.constraints || []) {
    if (c.type === "where" && c.op === "in") rows = rows.filter((row) => c.value.includes(row[c.field]));
    if (c.type === "where" && c.op === "==") rows = rows.filter((row) => row[c.field] === c.value);
    if (c.type === "orderBy") rows.sort((a, b) => { const x = sortValue(a[c.field]), y = sortValue(b[c.field]); const order = x < y ? -1 : x > y ? 1 : 0; return c.direction === "desc" ? -order : order; });
    if (c.type === "limit") rows = rows.slice(0, c.count);
  }
  const docs = rows.map(({ customerToken, recoveryCode, ...row }) => ({ id: row.id, data: () => withTimestamps(row) }));
  return { docs, size: docs.length, empty: docs.length === 0, forEach: (fn) => docs.forEach(fn) };
}

export function onSnapshot(ref, options, listener) {
  const next = typeof options === "function" ? options : listener;
  const emit = (state) => next(snapshotOf(ref, state));
  setTimeout(() => emit(load()), 0);
  const unsubscribe = subscribe(emit);
  // 다른 화면(같은 탭)에서 바뀐 내용도 보이도록 주기적으로 다시 읽는다.
  const timer = setInterval(() => emit(load()), 3000);
  return () => { unsubscribe(); clearInterval(timer); };
}

// 미리보기 전용 가짜 Firestore. 메모리 안의 DB(data.js)만 읽고 쓴다.
import { DB } from "./data.js";

export class Timestamp {
  constructor(ms) { this.ms = ms; this.seconds = Math.floor(ms / 1000); }
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
  static fromMillis(ms) { return new Timestamp(ms); }
  static fromDate(d) { return new Timestamp(d.getTime()); }
  static now() { return new Timestamp(Date.now()); }
}
export const serverTimestamp = () => Timestamp.now();
export const getFirestore = () => ({});

export const collection = (_db, ...p) => ({ kind: "col", path: p.join("/"), constraints: [] });
export function doc(base, ...p) {
  if (base?.kind === "col") {
    const id = p[0] || "mock" + Math.random().toString(36).slice(2, 10);
    return { kind: "doc", path: `${base.path}/${id}`, id };
  }
  return { kind: "doc", path: p.join("/"), id: p[p.length - 1] };
}
export const where = (f, op, v) => ({ t: "where", f, op, v });
export const orderBy = (f, d = "asc") => ({ t: "orderBy", f, d });
export const startAfter = (snapshot) => ({ t: "startAfter", id: snapshot.id });
export const limit = (n) => ({ t: "limit", n });
export const query = (c, ...cs) => ({ ...c, constraints: [...c.constraints, ...cs] });

const plain = (v) => (v instanceof Timestamp ? v.ms : v);
function docSnap(path, id) {
  const d = DB[path];
  return { id, ref: { kind: "doc", path, id }, exists: () => !!d, data: () => (d ? { ...d } : undefined), get: (f) => d?.[f], metadata: { fromCache: false } };
}
function match(x, op, v) {
  if (op === "==") return x === v;
  if (op === "!=") return x !== v;
  if (op === "array-contains") return (x || []).includes(v);
  if (op === "in") return v.includes(x);
  if (op === ">") return plain(x) > plain(v);
  if (op === ">=") return plain(x) >= plain(v);
  if (op === "<") return plain(x) < plain(v);
  if (op === "<=") return plain(x) <= plain(v);
  return true;
}
function runQuery(q) {
  const prefix = q.path + "/";
  let rows = Object.keys(DB)
    .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
    .map((k) => ({ id: k.slice(prefix.length), path: k, d: DB[k] }));
  for (const c of q.constraints) {
    if (c.t === "where") rows = rows.filter((r) => match(r.d[c.f], c.op, c.v));
    if (c.t === "orderBy") rows.sort((a, b) => {
      const x = plain(a.d[c.f]), y = plain(b.d[c.f]);
      const r = x > y ? 1 : x < y ? -1 : 0;
      return c.d === "desc" ? -r : r;
    });
    if (c.t === "startAfter") rows = rows.slice(rows.findIndex(row => row.id === c.id) + 1);
    if (c.t === "limit") rows = rows.slice(0, c.n);
  }
  const docs = rows.map((r) => docSnap(r.path, r.id));
  return { docs, size: docs.length, empty: !docs.length, forEach: (f) => docs.forEach(f), metadata: { fromCache: false } };
}
const snapshotOf = (r) => (r.kind === "doc" ? docSnap(r.path, r.id) : runQuery(r));

// 쓰기가 일어나면 구독 중인 화면을 다시 그려 실제처럼 바로 반영되게 한다.
const listeners = new Set();
export function notifyChange() { for (const l of listeners) l.next(snapshotOf(l.ref)); }
export function onSnapshot(ref, options, listener) {
  const next = typeof options === "function" ? options : listener;
  const l = { ref, next };
  listeners.add(l);
  const t = setTimeout(() => next(snapshotOf(ref)), 120);
  return () => { clearTimeout(t); listeners.delete(l); };
}
export const getDoc = async (r) => docSnap(r.path, r.id);
export const getDocFromServer = getDoc;
export const getDocs = async (q) => runQuery(q);
export const getCountFromServer = async (q) => ({ data: () => ({ count: runQuery(q).size }) });
export async function setDoc(r, d, opts) { DB[r.path] = opts?.merge ? { ...DB[r.path], ...d } : { ...d }; notifyChange(); }
export async function addDoc(c, d) { const r = doc(c); DB[r.path] = { ...d }; notifyChange(); return r; }
export async function deleteDoc(r) { delete DB[r.path]; notifyChange(); }

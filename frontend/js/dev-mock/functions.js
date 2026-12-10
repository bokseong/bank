// 미리보기 전용 가짜 Cloud Functions. 화면에 필요한 응답만 흉내 낸다.
import { CALLS, DB } from "./data.js";
import { notifyChange } from "./firestore.js";
import { BINGO_HANDLERS } from "./bingo.js";
import { BOOTH_HANDLERS } from "./booth.js";

const HANDLERS = {
  updateUserAccess: ({ uid, role, status }) => { Object.assign(DB[`users/${uid}`], { role, status }); return { ok: true }; },
  findTopupRecipients: ({ term }) => ({
    users: Object.entries(DB)
      .filter(([path, user]) => path.startsWith("users/") && user.status === "active"
        && ["member", "teacher", "booth_rep", "shop"].includes(user.role)
        && user[/^\d+$/.test(term) ? "studentId" : "name"] === term)
      .map(([path, user]) => ({ id: path.slice(6), name: user.name, studentId: user.studentId || "" })),
  }),
  adjustUserBalance: ({ uid, amount }) => { DB[`users/${uid}`].balance += amount; return { ok: true }; },
  ...BINGO_HANDLERS,
  ...BOOTH_HANDLERS,
  saveOperationalConfig: ({ config }) => { Object.assign(DB["info/site"], config); return { ok: true }; },
};
export const getFunctions = () => ({});
export const httpsCallable = (_f, name) => async (input = {}) => {
  await new Promise((r) => setTimeout(r, 250));
  if (HANDLERS[name]) { const data = HANDLERS[name](input); notifyChange(); return { data }; }
  return { data: typeof CALLS[name] === "function" ? CALLS[name](input) : CALLS[name] || {} };
};

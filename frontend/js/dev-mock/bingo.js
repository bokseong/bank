// 미리보기용 "학생회를 찾아라" 빙고. 서버(functions/bank/bingo-board.js)의 응답 모양만 흉내 낸다.
// 학생회 QR 찍기 확인: bingo.html?claim=BINGO1:demo:0:x 로 열면 망토 두른 임원 칸이 찍힌다.
import { DB, ME } from "./data.js";

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const CHARACTERS = {
  santa: { name: "크리스마스 모자 쓴 임원", emoji: "🎩", rare: false },
  rudolph: { name: "크리스마스 머리띠 한 임원", emoji: "🎀", rare: false },
  snowman: { name: "산타 망토 두른 임원", emoji: "🦸", rare: false },
  teacher: { name: "크리스마스 소품 착용한 선생님", emoji: "🎅", rare: true },
};
const meet = (key) => ({ id: `meet-${key}`, kind: CHARACTERS[key].rare ? "rare" : "council", character: key, emoji: CHARACTERS[key].emoji, label: `${CHARACTERS[key].name} 만나기`, kindLabel: CHARACTERS[key].rare ? "레어 ★" : "학생회" });
const CELLS = [
  meet("santa"),
  { id: "pay-먹거리", kind: "booth", payment: true, category: "먹거리", emoji: "🍡", label: "반 먹거리 부스에서 결제", kindLabel: "결제" },
  { id: "council-booth", kind: "councilBooth", emoji: "🏫", label: "학생회 먹거리 부스 들르기", kindLabel: "학생회" },
  { id: "spot-photo", kind: "booth", spot: "photo", emoji: "📸", label: "학생회 포토부스", kindLabel: "체험" },
  meet("teacher"),
  meet("rudolph"),
  { id: "donation", kind: "booth", spot: "donation", donation: true, emoji: "💝", label: "기부 부스에 기부", kindLabel: "기부" },
  meet("snowman"),
  { id: "spot-keyring", kind: "booth", spot: "keyring", emoji: "🧧", label: "새해소원 부적 키링", kindLabel: "체험" },
];
const PATH = `bingo/state/boards/${ME}`;

function summary(done) {
  const doneCount = CELLS.filter((cell) => done[cell.id]).length;
  const lines = LINES.filter((line) => line.every((i) => done[CELLS[i].id])).length;
  return { doneCount, lines, tickets: doneCount === 9 ? 3 : lines >= 3 ? 2 : lines >= 1 ? 1 : 0, complete: doneCount === 9 };
}
function next(done) {
  let best = null;
  for (const line of LINES) {
    const missing = line.map((i) => CELLS[i]).filter((cell) => !done[cell.id]);
    if (missing.length && (!best || missing.length < best.length)) best = missing;
  }
  return best && { remaining: best.length, labels: best.map((cell) => cell.label) };
}
const view = (board) => ({ cells: board.cells.map((cell) => ({ ...cell, done: !!board.done[cell.id] })), ...summary(board.done), next: next(board.done) });

// 시안과 같은 상태(6/9칸, 1줄)로 시작한다.
const startDone = Object.fromEntries(["meet-santa", "pay-먹거리", "spot-photo", "meet-rudolph", "donation", "spot-keyring"].map((id) => [id, { at: Date.now(), source: "mock" }]));
DB[PATH] = { cells: CELLS, done: startDone, ...summary(startDone), name: "김도영", studentId: "20317" };

let officer = { character: "rudolph", team: "학생회 기획부", active: true, meetCount: 87, recentCount: 14 };
const officerView = () => {
  const window = Math.floor(Date.now() / 30000);
  const base = { ...officer, characters: CHARACTERS };
  return officer.active ? { ...base, token: `BINGO1:mock-officer:${window}:${String(window).padEnd(22, "x").slice(0, 22)}`, expiresAt: (window + 1) * 30000, serverNow: Date.now() } : base;
};

export const BINGO_HANDLERS = {
  getBingoBoard: () => ({ board: view(DB[PATH]) }),
  getBingoOfficerQr: () => officerView(),
  setBingoOfficer: ({ character, team, active }) => { officer = { ...officer, character, team, active }; return officerView(); },
  claimBingoOfficer: ({ token }) => {
    const [, uid, windowText] = String(token).split(":");
    if (uid !== "demo" && Number(windowText) < Math.floor(Date.now() / 30000) - 1) throw Object.assign(new Error("QR이 만료되었어요. 임원에게 새 QR을 보여 달라고 해 주세요."), { code: "deadline-exceeded" });
    const key = uid === "demo" ? "snowman" : officer.character;
    const board = DB[PATH];
    const id = `meet-${key}`;
    const alreadyDone = !!board.done[id];
    const done = { ...board.done, [id]: { at: Date.now(), source: "mock" } };
    DB[PATH] = { ...board, done, ...summary(done) };
    return { alreadyDone, board: view(DB[PATH]), character: key, characterName: CHARACTERS[key].name, emoji: CHARACTERS[key].emoji, team: officer.team };
  },
  listBingoEntrants: () => ({
    rows: [
      { uid: "u1", name: "이서연", studentId: "10108", lines: 3, tickets: 3, complete: true },
      { uid: ME, name: "김도영", studentId: "20317", lines: 1, tickets: 1, complete: false },
      { uid: "u5", name: "강서아", studentId: "10136", lines: 1, tickets: 1, complete: false },
    ],
    totalTickets: 5, completeCount: 1,
  }),
};

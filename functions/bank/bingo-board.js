// "학생회를 찾아라" 빙고판의 순수 로직. Firestore에 의존하지 않아 테스트에서 바로 불러 쓴다.
import crypto from "node:crypto";
import {publicBoothCategory} from "./booth-categories.js";

export const BINGO_QR_WINDOW_MS = 30 * 1000;
export const BINGO_QR_PREFIX = "BINGO1";

// 임원이 고를 수 있는 코스튬. rare는 레어 칸(크리스마스 소품을 착용한 선생님)이다.
// 키(santa 등)는 이미 만들어진 빙고판·임원 설정과 맞추려고 그대로 두고, 이름과 그림만 바꾼다.
export const BINGO_CHARACTERS = {
  santa: { name: "크리스마스 모자 쓴 임원", emoji: "🎩", rare: false },
  rudolph: { name: "크리스마스 머리띠 한 임원", emoji: "🎀", rare: false },
  snowman: { name: "산타 망토 두른 임원", emoji: "🦸", rare: false },
  teacher: { name: "크리스마스 소품 착용한 선생님", emoji: "🎅", rare: true },
};

const CATEGORY_CELLS = {
  먹거리: { emoji: "🍡", label: "먹거리 부스에서 결제", kindLabel: "부스" },
  체험: { emoji: "🎯", label: "체험 부스 1곳", kindLabel: "부스" },
  게임: { emoji: "🎮", label: "게임 부스 1곳", kindLabel: "부스" },
  기부: { emoji: "💝", label: "기부 부스 들르기", kindLabel: "기부" },
  전시: { emoji: "🖼️", label: "전시 부스 1곳", kindLabel: "부스" },
  판매: { emoji: "🛍️", label: "판매 부스에서 결제", kindLabel: "부스" },
  공연: { emoji: "🎤", label: "공연 부스 1곳", kindLabel: "부스" },
  기타: { emoji: "🎪", label: "기타 부스 1곳", kindLabel: "부스" },
};

export const BINGO_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export function boothCell(condition) {
  if (condition.category) {
    const info = CATEGORY_CELLS[condition.category] || CATEGORY_CELLS.기타;
    return { id: `cat-${condition.category}`, kind: "booth", category: condition.category, ...info };
  }
  return { id: `floor-${condition.floor}`, kind: "booth", floor: condition.floor, emoji: "🏫", label: `${condition.floor}층 부스에서 결제`, kindLabel: "부스" };
}

export function characterCell(key) {
  const character = BINGO_CHARACTERS[key];
  return {
    id: `meet-${key}`, kind: character.rare ? "rare" : "council", character: key, emoji: character.emoji,
    label: `${character.name} 만나기`, kindLabel: character.rare ? "레어 ★" : "학생회",
  };
}

// 저장된 판의 만나기 칸 이름·그림을 지금 캐릭터 설정으로 맞춘다(칸 id와 위치는 그대로).
export function refreshCharacterCell(cell) {
  return cell?.character && BINGO_CHARACTERS[cell.character] ? { ...cell, ...characterCell(cell.character) } : cell;
}

// 학생회 먹거리 부스 칸. 반 부스의 "먹거리" 결제 칸과 헷갈리지 않게 학생회 색으로 보인다.
export function councilBoothCell() {
  return { id: "council-booth", kind: "councilBooth", emoji: "🏫", label: "학생회 먹거리 부스 들르기", kindLabel: "학생회" };
}

// 저장된 판의 학생회 먹거리 부스 칸 이름도 지금 이름으로 맞춘다.
export function refreshCell(cell) {
  if (cell?.kind === "councilBooth") return { ...cell, ...councilBoothCell() };
  return refreshCharacterCell(cell);
}

// ---- 새 판(2026-12 개편): 모든 학생이 같은 구성 ----
// 임원 4 + 학생회 먹거리 부스 1 + 결제 1(아무 부스 또는 반 먹거리 부스) + 지정 부스 3(기부·포토부스·부적 키링).
// 모든 부스 칸은 돈을 낸 결제로만 채운다(0원 결제는 어느 칸도 채우지 않는다).
const PAYMENT_LABELS = { 먹거리: "반 먹거리 부스에서 결제", 체험: "체험 부스에서 결제", 전시: "전시 부스에서 결제", 기타: "기타 부스에서 결제" };

export function paymentCell(category) {
  if (!category) return { id: "pay-any", kind: "booth", payment: true, emoji: "💳", label: "아무 부스에서 결제", kindLabel: "결제" };
  return { id: `pay-${category}`, kind: "booth", payment: true, category, emoji: CATEGORY_CELLS[category]?.emoji || "💳", label: PAYMENT_LABELS[category] || `${category} 부스에서 결제`, kindLabel: "결제" };
}

// 관리자가 부스 관리에서 부스마다 지정하는 빙고 칸. 칸마다 부스는 한 곳뿐이다.
// 지정된 부스에서 결제하면 그 칸만 채운다(아무 부스·반 먹거리 결제 칸은 채우지 않는다).
export const BINGO_SPOTS = {
  donation: { id: "donation", emoji: "💝", label: "기부 부스에 기부", kindLabel: "기부", name: "기부 부스" },
  photo: { id: "spot-photo", emoji: "📸", label: "학생회 포토부스", kindLabel: "체험", name: "학생회 포토부스" },
  keyring: { id: "spot-keyring", emoji: "🧧", label: "새해소원 부적 키링", kindLabel: "체험", name: "새해소원 부적 키링" },
};
export const BINGO_SPOT_KEYS = Object.keys(BINGO_SPOTS);

// 예전에 기부 부스를 bingoDonation으로 지정한 부스도 같은 칸으로 본다.
export function boothSpot(booth) {
  if (BINGO_SPOT_KEYS.includes(booth?.bingoSpot)) return booth.bingoSpot;
  return booth?.bingoDonation === true ? "donation" : "";
}

export function spotCell(key) {
  const { name, ...cell } = BINGO_SPOTS[key];
  return { ...cell, kind: "booth", spot: key, ...(key === "donation" ? { donation: true } : {}) };
}
export const donationCell = () => spotCell("donation");

const paidProduct = (booth) => (booth.products || []).some((item) => Number(item?.price) > 0);

// 결제 칸 후보: "아무 부스"와 "반 먹거리 부스"(유료 메뉴가 있는 먹거리 부스가 있을 때).
// 빙고 칸으로 지정된 부스는 세지 않는다.
export const PAYMENT_CATEGORIES = ["먹거리"];
export function paymentChoices(booths) {
  const categories = new Set();
  for (const booth of booths) {
    if (!booth?.merchantUid || boothSpot(booth) || !paidProduct(booth)) continue;
    categories.add(publicBoothCategory(booth.category));
  }
  return [null, ...PAYMENT_CATEGORIES.filter((category) => categories.has(category))];
}

function shuffle(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// 칸 구성을 바꾸면 올린다. 이보다 낮은 판은 다음에 열 때 새 구성으로 다시 만든다.
export const BINGO_BOARD_VERSION = 4;

// 3×3 판을 만든다. 임원 4칸만으로 한 줄이 완성되지 않게 해서
// 모든 줄에 장소 칸(결제·참여·기부·학생회 먹거리 부스)이 하나 이상 들어가게 한다.
export function createBoardCells(booths, random = Math.random) {
  const choices = paymentChoices(booths);
  const pay = choices[Math.floor(random() * choices.length)] ?? null;
  const people = ["santa", "rudolph", "snowman", "teacher"].map(characterCell);
  const places = [paymentCell(pay), ...BINGO_SPOT_KEYS.map(spotCell), councilBoothCell()];
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const order = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8], random);
    const personSlots = new Set(order.slice(0, 4));
    if (BINGO_LINES.some((line) => line.every((index) => personSlots.has(index)))) continue;
    const shuffledPeople = shuffle(people, random);
    const shuffledPlaces = shuffle(places, random);
    return Array.from({ length: 9 }, (_, index) => (personSlots.has(index) ? shuffledPeople.shift() : shuffledPlaces.shift()));
  }
  // 200번 안에 못 찾는 경우는 사실상 없지만, 조건을 만족하는 고정 배치로 마무리한다.
  const fixed = [people[0], places[0], people[1], places[1], places[2], places[3], people[2], places[4], people[3]];
  return fixed;
}

export function completedLines(cells, done) {
  return BINGO_LINES.filter((line) => line.every((index) => cells[index] && done?.[cells[index].id]));
}

// 응모권: 빙고 1줄 1장, 3줄 2장, 9칸 모두 3장(쌓이지 않고 가장 높은 단계만 받는다).
export function ticketsFor(lineCount, complete = false) {
  if (complete) return 3;
  if (lineCount >= 3) return 2;
  return lineCount >= 1 ? 1 : 0;
}

export function boardSummary(cells, done) {
  const doneCount = cells.filter((cell) => done?.[cell.id]).length;
  const lines = completedLines(cells, done).length;
  const complete = doneCount === cells.length;
  return { doneCount, lines, tickets: ticketsFor(lines, complete), complete };
}

// 영수증 한 장이 채우는 아직 안 채운 칸들(맞는 칸은 모두 함께 채운다).
// 돈을 낸 결제만 센다. 빙고 칸으로 지정된 부스(기부·포토부스·키링)의 결제는 그 칸만 채운다.
export function matchingBoothCells(cells, done, booth, amount = 1) {
  if (!booth || !(Number(amount) > 0)) return [];
  const floor = Number(booth.floor);
  const category = publicBoothCategory(booth.category);
  const spot = boothSpot(booth);
  const sameCategory = (cell) => cell.category === booth.category || cell.category === category;
  return cells.filter((cell) => {
    if (cell.kind !== "booth" || done?.[cell.id]) return false;
    const cellSpot = cell.spot || (cell.donation ? "donation" : "");
    if (cellSpot || spot) return cellSpot === spot;
    if (cell.payment) return !cell.category || sameCategory(cell);
    // 개편 전에 만든 판의 분류·층·참여 칸.
    return (cell.category && sameCategory(cell)) || (cell.floor && cell.floor === floor);
  });
}

// 다음 빙고까지 가장 적게 남은 줄. 스캔 결과 모달의 "빙고까지 N칸!"에 쓴다.
export function nearestLine(cells, done) {
  let best = null;
  for (const line of BINGO_LINES) {
    const missing = line.map((index) => cells[index]).filter((cell) => !done?.[cell.id]);
    if (!missing.length) continue;
    if (!best || missing.length < best.length) best = missing;
  }
  return best ? { remaining: best.length, labels: best.map((cell) => cell.label) } : null;
}

export function bingoWindow(now = Date.now()) {
  return Math.floor(now / BINGO_QR_WINDOW_MS);
}

function signWindow(seed, uid, window) {
  return crypto.createHmac("sha256", seed).update(`${uid}:${window}`).digest("base64url").slice(0, 22);
}

export function makeBingoToken(seed, uid, now = Date.now()) {
  const window = bingoWindow(now);
  return { token: `${BINGO_QR_PREFIX}:${uid}:${window}:${signWindow(seed, uid, window)}`, expiresAt: (window + 1) * BINGO_QR_WINDOW_MS };
}

export function parseBingoToken(token) {
  const parts = String(token || "").trim().split(":");
  if (parts.length !== 4 || parts[0] !== BINGO_QR_PREFIX) return null;
  const [, uid, windowText, signature] = parts;
  const window = Number(windowText);
  if (!uid || uid.length > 128 || uid.includes("/") || !Number.isSafeInteger(window) || !/^[\w-]{22}$/.test(signature)) return null;
  return { uid, window, signature };
}

// 화면에 떠 있는 QR과 바로 직전 QR까지 받는다(바뀌는 순간 찍어도 실패하지 않게).
export function verifyBingoToken(seed, parsed, now = Date.now()) {
  if (!seed || !parsed) return false;
  const current = bingoWindow(now);
  if (parsed.window !== current && parsed.window !== current - 1) return false;
  const expected = Buffer.from(signWindow(seed, parsed.uid, parsed.window));
  const actual = Buffer.from(parsed.signature);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// 빙고판 화면 공통 도우미. 칸 판정의 기준은 서버(functions/bank/bingo-board.js)다.
export const BINGO_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];
export const BINGO_TOKEN_PREFIX = "BINGO1:";

export const isBingoToken = (text) => String(text || "").startsWith(BINGO_TOKEN_PREFIX);

// 완성된 줄에 속한 칸 번호.
export function lineIndexes(cells) {
  const set = new Set();
  BINGO_LINES.forEach((line) => {
    if (line.every((index) => cells[index]?.done)) line.forEach((index) => set.add(index));
  });
  return set;
}

// Firestore 판 문서(done 맵)를 화면용 칸 목록으로 바꾼다.
export function cellsFromBoard(board) {
  if (!board?.cells) return [];
  return board.cells.map((cell) => ({ ...cell, done: cell.done ?? !!board.done?.[cell.id] }));
}

export function rewardRows(lines, doneCount) {
  return [
    { label: "빙고 1줄", reward: "응모권 1장", ok: lines >= 1, left: `${Math.max(0, 1 - lines)}줄 남음` },
    { label: "빙고 3줄", reward: "응모권 2장", ok: lines >= 3, left: `${Math.max(0, 3 - lines)}줄 남음` },
    { label: "9칸 모두", reward: "응모권 3장", ok: doneCount >= 9, left: `${Math.max(0, 9 - doneCount)}칸 남음` },
  ];
}

// 중앙정원 추첨 상품. 이름이나 개수가 바뀌면 여기만 고친다.
export const BINGO_PRIZES = [
  { name: "치이카와 우사기 봉제인형 쿠션 (75cm)", count: 2 },
  { name: "고개를 흔드는 핑구 블루투스 스피커", count: 1 },
  { name: "담요", count: 2 },
];

export const stampText = (cell) => (cell.kind === "council" || cell.kind === "rare" ? "만났다!" : "완료");

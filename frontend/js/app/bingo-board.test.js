import { describe, expect, it } from 'vitest';
import { BINGO_LINES, boardSummary, refreshCharacterCell, createBoardCells, makeBingoToken, matchingBoothCells, nearestLine, parseBingoToken, verifyBingoToken } from '../../../functions/bank/bingo-board.js';

const booths = [
  { merchantUid: 'a', category: '먹거리', floor: 1 },
  { merchantUid: 'b', category: '체험', floor: 3 },
  { merchantUid: 'c', category: '기부', floor: 2 },
  { merchantUid: '', category: '공연', floor: 4 },
];
const isPlace = (cell) => cell.kind === 'booth' || cell.kind === 'councilBooth';

describe('빙고판 배치', () => {
  it('모든 줄에 부스 칸이 하나 이상 들어간다', () => {
    for (let i = 0; i < 300; i += 1) {
      const cells = createBoardCells(booths);
      expect(cells).toHaveLength(9);
      expect(new Set(cells.map((cell) => cell.id)).size).toBe(9);
      expect(cells.filter((cell) => cell.kind === 'council')).toHaveLength(3);
      expect(cells.filter((cell) => cell.kind === 'rare')).toHaveLength(1);
      expect(cells.filter((cell) => cell.kind === 'councilBooth')).toHaveLength(1);
      for (const line of BINGO_LINES) expect(line.some((index) => isPlace(cells[index]))).toBe(true);
    }
  });

  it('결제가 없는 부스(공연 4층)는 칸 후보로 쓰지 않는다', () => {
    for (let i = 0; i < 100; i += 1) {
      const ids = createBoardCells(booths).map((cell) => cell.id);
      expect(ids).not.toContain('cat-공연');
      expect(ids).not.toContain('floor-4');
    }
  });

  it('줄 수에 따라 응모권을 계산한다', () => {
    const cells = createBoardCells(booths);
    const done = {};
    expect(boardSummary(cells, done)).toMatchObject({ doneCount: 0, lines: 0, tickets: 0, complete: false });
    BINGO_LINES[0].forEach((index) => { done[cells[index].id] = { at: 1 }; });
    expect(boardSummary(cells, done)).toMatchObject({ lines: 1, tickets: 1 });
    [...BINGO_LINES[3], ...BINGO_LINES[4]].forEach((index) => { done[cells[index].id] = { at: 1 }; });
    const partial = boardSummary(cells, done);
    expect(partial.lines).toBeGreaterThanOrEqual(3);
    expect(partial).toMatchObject({ tickets: 2, complete: false });
    cells.forEach((cell) => { done[cell.id] = { at: 1 }; });
    expect(boardSummary(cells, done)).toMatchObject({ doneCount: 9, lines: 8, tickets: 3, complete: true });
    expect(nearestLine(cells, done)).toBeNull();
  });

  it('결제한 부스의 분류나 층과 맞는 칸만 고른다', () => {
    const cells = [
      { id: 'cat-체험', kind: 'booth', category: '체험' },
      { id: 'floor-3', kind: 'booth', floor: 3 },
      { id: 'floor-1', kind: 'booth', floor: 1 },
      { id: 'meet-santa', kind: 'council', character: 'santa' },
    ];
    expect(matchingBoothCells(cells, {}, { category: '체험', floor: 3 }).map((cell) => cell.id)).toEqual(['cat-체험', 'floor-3']);
    expect(matchingBoothCells(cells, { 'floor-3': { at: 1 } }, { category: '먹거리', floor: 3 })).toEqual([]);
  });
});

describe('코스튬 이름 바꾸기', () => {
  it('이미 만든 판의 만나기 칸도 지금 이름과 그림으로 보여 준다', () => {
    const old = { id: 'meet-teacher', kind: 'rare', character: 'teacher', emoji: '👨‍🏫', label: '산타 선생님 만나기', kindLabel: '레어 ★' };
    expect(refreshCharacterCell(old)).toMatchObject({ id: 'meet-teacher', kind: 'rare', emoji: '🎅', label: '산타 풀세트 선생님 만나기' });
    const booth = { id: 'floor-3', kind: 'booth', floor: 3 };
    expect(refreshCharacterCell(booth)).toBe(booth);
  });
});

describe('임원 QR', () => {
  it('지금 QR과 바로 전 QR만 통과한다', () => {
    const now = 1_000_000_000_000;
    const { token, expiresAt } = makeBingoToken('seed', 'officer', now);
    expect(expiresAt).toBeGreaterThan(now);
    const parsed = parseBingoToken(token);
    expect(verifyBingoToken('seed', parsed, now)).toBe(true);
    expect(verifyBingoToken('seed', parsed, now + 30_000)).toBe(true);
    expect(verifyBingoToken('seed', parsed, now + 60_000)).toBe(false);
    expect(verifyBingoToken('other', parsed, now)).toBe(false);
    expect(parseBingoToken('hello')).toBeNull();
    expect(verifyBingoToken('seed', { ...parsed, uid: 'someone' }, now)).toBe(false);
  });
});

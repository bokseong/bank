import { describe, expect, it } from 'vitest';
import { BINGO_LINES, boardSummary, refreshCell, refreshCharacterCell, createBoardCells, paymentChoices, makeBingoToken, matchingBoothCells, nearestLine, parseBingoToken, verifyBingoToken } from '../../../functions/bank/bingo-board.js';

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

  it('개편 전에 만든 판: 결제한 부스의 분류나 층과 맞는 칸만 고른다', () => {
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

describe('개편한 빙고판(모든 학생 같은 구성)', () => {
  const festival = [
    { merchantUid: 'food', category: '먹거리', floor: 3, products: [{ price: 2000 }] },
    { merchantUid: 'escape', category: '체험', floor: 2, products: [{ price: 0, ticket: true }] },
    { merchantUid: 'game', category: '게임', floor: 4, products: [{ price: 1000 }] },
    { merchantUid: 'art', category: '전시', floor: 3, products: [{ price: 1500 }] },
    { merchantUid: 'give', category: '기타', floor: 2, bingoDonation: true, products: [{ price: 1000 }] },
  ];
  const paid = (cells) => cells.filter((cell) => cell.payment);

  it('결제 1칸, 체험·기타 참여, 기부, 학생회 부스, 임원 4칸으로 만든다', () => {
    for (let i = 0; i < 200; i += 1) {
      const cells = createBoardCells(festival);
      expect(paid(cells)).toHaveLength(1);
      expect(cells.filter((cell) => cell.join).map((cell) => cell.category).sort()).toEqual(['기타', '체험']);
      expect(cells.filter((cell) => cell.donation)).toHaveLength(1);
      expect(cells.find((cell) => cell.kind === 'councilBooth')).toMatchObject({ label: '학생회 부스 들르기', kindLabel: '학생회' });
      expect(cells.filter((cell) => cell.kind === 'council' || cell.kind === 'rare')).toHaveLength(4);
      for (const line of BINGO_LINES) expect(line.some((index) => isPlace(cells[index]))).toBe(true);
    }
  });

  it('결제 칸은 아무 부스 또는 반 먹거리 부스이고, 체험·기타와 기부 부스는 후보가 아니다', () => {
    expect(paymentChoices(festival)).toEqual([null, '먹거리']);
    expect(paymentChoices(festival.filter((booth) => booth.category !== '먹거리'))).toEqual([null]);
    const seen = new Set();
    for (let i = 0; i < 300; i += 1) seen.add(paid(createBoardCells(festival))[0].id);
    expect([...seen].sort()).toEqual(['pay-any', 'pay-먹거리']);
  });

  it('영수증 한 장이 맞는 칸을 모두 채우고, 0원은 참여 칸만, 기부 부스는 기부 칸만 채운다', () => {
    const cells = [paymentCellFor('체험'), { id: 'join-체험', kind: 'booth', join: true, category: '체험' }, { id: 'join-기타', kind: 'booth', join: true, category: '기타' }, { id: 'donation', kind: 'booth', donation: true }];
    const ids = (booth, amount) => matchingBoothCells(cells, {}, booth, amount).map((cell) => cell.id);
    expect(ids(festival[1], 3000)).toEqual(['pay-체험', 'join-체험']);
    expect(ids(festival[1], 0)).toEqual(['join-체험']);
    expect(ids(festival[0], 0)).toEqual([]);
    expect(ids(festival[0], 2000)).toEqual([]);
    expect(ids(festival[4], 1000)).toEqual(['donation']);
    expect(ids(festival[4], 0)).toEqual([]);
    // 예전 '전시' 부스는 기타 참여 칸을 채운다.
    expect(ids(festival[3], 0)).toEqual(['join-기타']);
    const any = [{ id: 'pay-any', kind: 'booth', payment: true }];
    expect(matchingBoothCells(any, {}, festival[0], 2000).map((cell) => cell.id)).toEqual(['pay-any']);
    expect(matchingBoothCells(any, {}, festival[4], 1000)).toEqual([]);
  });

  it('이미 만든 판의 학생회 부스 칸도 새 이름으로 보여 준다', () => {
    const old = { id: 'council-booth', kind: 'councilBooth', emoji: '🍢', label: '학생회 먹거리 받기', kindLabel: '학생회 부스' };
    expect(refreshCell(old)).toMatchObject({ id: 'council-booth', label: '학생회 부스 들르기', kindLabel: '학생회' });
  });
});

const paymentCellFor = (category) => ({ id: `pay-${category}`, kind: 'booth', payment: true, category });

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

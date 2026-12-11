import { expect, it } from 'vitest';
import { TOPUP_MAX, TOPUP_STEP, topUpPackages } from './topup';

it('고른 금액을 큰 상품권부터 나눈다', () => {
  expect(topUpPackages(16000)).toEqual({ 10000: 1, 5000: 1, 1000: 1 });
  expect(topUpPackages(20000)).toEqual({ 20000: 1 });
  expect(topUpPackages(9000)).toEqual({ 5000: 1, 1000: 4 });
  expect(topUpPackages(0)).toEqual({});
});

it('1,000원 단위의 모든 금액이 정확히 나뉜다', () => {
  for (let amount = TOPUP_STEP; amount <= TOPUP_MAX; amount += TOPUP_STEP) {
    const total = Object.entries(topUpPackages(amount)).reduce((sum, [unit, count]) => sum + Number(unit) * count, 0);
    expect(total).toBe(amount);
  }
});

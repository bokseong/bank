import { expect, it } from 'vitest';
import { TOPUP_MAX, TOPUP_STEP, topUpPackages, topUpQueueView } from './topup';

it('고유 금액 대기는 내 앞의 신청자 수를 표시하고 확인 중인 순번을 추정하지 않는다', () => {
  expect(topUpQueueView({queueId:'a', position:1}).ahead).toBe(0);
  expect(topUpQueueView({queueId:'b', position:470}).ahead).toBe(469);
  expect(topUpQueueView({queueId:'b', ahead:2, requestedPoints:10000, offerUntil:123}))
    .toEqual({id:'b', ahead:2, position:3, requestedPoints:10000, offerUntil:123});
  expect(topUpQueueView({queueId:'c'}).ahead).toBeNull();
});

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

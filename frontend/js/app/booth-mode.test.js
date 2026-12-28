import { expect, it } from 'vitest';
import { boothMode, receivingMode } from './booth-mode';

it('현장 결제와 예약 설정을 하나의 부스 상태로 묶는다', () => {
  expect(receivingMode({ enabled: true, reservationEnabled: true })).toBe('all');
  expect(receivingMode({ enabled: true })).toBe('all');
  expect(receivingMode({ enabled: true, reservationEnabled: false })).toBe('onsite');
  expect(receivingMode({ enabled: false, reservationEnabled: true })).toBe('book');
  expect(receivingMode({ enabled: false, reservationEnabled: false })).toBe('none');
});
it('휴식이 끝나면 쉬기 전 방식으로 돌아간다', () => {
  const policy = { enabled: true, reservationEnabled: false };
  expect(boothMode(policy, true)).toBe('rest');
  expect(boothMode(policy, false)).toBe('onsite');
});

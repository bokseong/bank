import { expect, it } from 'vitest';
import { accountLinks } from '../../public/account-shortcuts.js';
import { autoTopupRoles, creditOperatorRoles } from '../../../functions/bank/bank-roles.js';

const paths = (role, extra = {}, systemOpen = true) =>
  accountLinks({ role, status: 'active', ...extra }, { systemOpen }).map(([path]) => path);

it('홈과 부스 지도는 계정에 맞는 충전 및 조회 경로를 사용한다', () => {
  for (const role of autoTopupRoles)
    expect(paths(role)).toEqual(['index.html', 'reservation/', 'topup.html', 'history.html', 'about.html#contact']);
  for (const role of creditOperatorRoles)
    expect(paths(role)).toEqual(['index.html', 'admin.html', 'points.html', 'history.html', 'settings.html']);
  expect(paths('deposit_checker')).toEqual(['index.html', 'deposit.html', 'settings.html']);
});

it('부스 대표는 상점 모드에서도 문의 창구를 열 수 있다', () => {
  for (const role of ['booth_rep', 'admin1'])
    expect(paths(role, { boothSession: { boothId: 'room1' } })).toEqual(['index.html', 'reservations.html', ...(role==='booth_rep'?['about.html#contact']:[])]);
});

it('로그아웃, 이용 정지, 정산 계정과 운영 중지 시 제한을 적용한다', () => {
  expect(accountLinks(null)).toEqual([['index.html', 'Building2', '홈']]);
  expect(paths('admin1', { status: 'suspended' })).toEqual(['index.html']);
  expect(paths('member', { systemMerchant: true })).toEqual(['index.html']);
  expect(paths('admin2', {}, false)).toEqual(['index.html']);
  expect(paths('admin1', {}, false)).toEqual(paths('admin1'));
});

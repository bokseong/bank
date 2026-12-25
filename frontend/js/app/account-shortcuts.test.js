import { expect, it } from 'vitest';
import { accountLinks, shortcutProfile } from '../../public/account-shortcuts.js';
import { autoTopupRoles, creditOperatorRoles } from '../../../functions/bank/bank-roles.js';

const paths = (role, extra = {}, systemOpen = true) =>
  accountLinks({ role, status: 'active', ...extra }, { systemOpen }).map(([path]) => path);

it('홈과 부스 지도는 계정에 맞는 충전 및 조회 경로를 사용한다', () => {
  for (const role of ["member", "teacher", "booth_rep"])
    expect(paths(role)).toEqual(['index.html', 'reservation/', 'topup.html', 'history.html', 'about.html#contact']);
  for (const role of ['support', 'council']) {
    expect(autoTopupRoles).toContain(role);
    expect(creditOperatorRoles).not.toContain(role);
    expect(paths(role)).toContain(role === 'support' ? 'reservation/admin.html' : 'bingo-officer.html');
    expect(paths(role)).not.toContain('points.html');
  }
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
  expect(paths('support', {}, false)).toEqual(['index.html']);
  expect(paths('admin1', {}, false)).toEqual(paths('admin1'));
});

it('학생회 예약 화면은 현재 인증 시각과 일치하는 부스 모드에만 운영 메뉴를 표시한다', () => {
  const menu=(data,time=20)=>accountLinks(shortcutProfile({status:'active',...data},time),{systemOpen:true}).map(x=>x[2]);
  const rep={role:'class_rep',boothSession:{boothId:'booth-3124',authTime:20}};
  expect(menu(rep)).toEqual(['부스 관리','부스 예약','문의']);
  expect(menu(rep,21)).toEqual(['홈','학생회 부스','충전','내역','문의']);
  expect(menu({role:'student'})).toEqual(menu({role:'teacher'}));
  expect(menu({role:'admin'})).toEqual(['홈','관리','충전','거래','설정']);
  expect(menu({role:'field_admin'})).toEqual(menu({role:'support'}));
  expect(menu({role:'admin1',withdrawalId:'pending'})).toEqual(['홈']);
  expect(menu({role:'member',status:'suspended'})).toEqual(['홈']);
});

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthenticatedApp } from './App';

vi.mock('../firebase', () => ({ auth: {}, functions: {}, db: {} }));
vi.mock('./useSession', () => ({
  useSession: () => ({
    user: { uid: 'rep' },
    profile: { id: 'rep', role: 'booth_rep', status: 'active', boothSession: { boothId: 'room1' } },
    config: { systemOpen: true, festivalName: '축제은행' },
  }),
}));

afterEach(() => vi.unstubAllGlobals());
it('상점 홈에 공통 메뉴와 담당 부스의 판매 도구를 표시한다', () => {
  vi.stubGlobal('location', { pathname: '/bank/' });
  const html = renderToStaticMarkup(React.createElement(AuthenticatedApp));
  for (const label of ['축제은행', '상점 홈', '<nav>', '부스 예약', '상품 등록·수정', '현장 결제']) {
    expect(html).toContain(label);
  }
  for (const page of ['reservations.html', 'booth-management.html']) {
    expect((html.match(new RegExp('href="[^"]*' + page + '"', 'g')) || []).length).toBe(1);
  }
  expect(html).not.toContain('근무 부스 예약 조회');
  expect(html).not.toContain('href="/bank/topup.html"');
});
it('상점 모드에서 예약 메뉴를 열면 부스 예약을 표시한다', () => {
  vi.stubGlobal('location', { pathname: '/bank/reservations.html' });
  const html = renderToStaticMarkup(React.createElement(AuthenticatedApp));
  expect(html).toContain('<h1>부스 예약</h1>');
  expect(html).not.toContain('내 대기 현황');
});

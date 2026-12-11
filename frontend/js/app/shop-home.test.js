import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthenticatedApp } from './App';

vi.mock('../firebase', () => ({ auth: {}, functions: {}, db: {} }));
vi.mock('./useSession', () => ({
  useSession: () => ({
    user: { uid: 'rep' },
    profile: { id: 'rep', role: 'booth_rep', status: 'active', boothSession: { boothId: 'room1' } },
    config: { systemOpen: true, festivalName: '복성페이' },
  }),
}));

afterEach(() => vi.unstubAllGlobals());
it('부스 모드의 홈은 부스 관리 화면이고 아래 탭은 부스 관리·부스 예약뿐이다', () => {
  vi.stubGlobal('location', { pathname: '/bank/', search: '' });
  const html = renderToStaticMarkup(React.createElement(AuthenticatedApp));
  for (const label of ['복성페이', '<nav>', '<h1 class="bm-title">부스 관리</h1>', '부스 예약']) {
    expect(html).toContain(label);
  }
  expect((html.match(/href="[^"]*reservations\.html"/g) || []).length).toBe(1);
  expect(html).not.toContain('href="/bank/booth-management.html"');
  expect(html).not.toContain('href="/bank/topup.html"');
});
it('상점 모드에서 예약 메뉴를 열면 부스 예약을 표시한다', () => {
  vi.stubGlobal('location', { pathname: '/bank/reservations.html' });
  const html = renderToStaticMarkup(React.createElement(AuthenticatedApp));
  expect(html).toContain('<h1>부스 예약</h1>');
  expect(html).not.toContain('내 대기 현황');
});

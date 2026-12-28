import React from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthenticatedApp } from './App';

vi.mock("../firestoreClient", () => ({ db:{} }));
vi.mock('../firebase', () => ({ auth: {}, functions: {}, db: {} }));
vi.mock('./useSession', () => ({
  useSession: () => ({
    user: { uid: 'rep' },
    profile: { id: 'rep', role: 'booth_rep', status: 'active', boothSession: { boothId: 'room1' } },
    config: { systemOpen: true, festivalName: '복성페이' },
  }),
}));

// Static markup would only render Suspense's loading indicator.
async function renderPage() {
  const stream = await renderToReadableStream(React.createElement(AuthenticatedApp));
  await stream.allReady;
  return new Response(stream).text();
}
afterEach(() => vi.unstubAllGlobals());
it('부스 모드의 홈은 부스 관리 화면이고 아래 탭에 부스 예약이 없다', async () => {
  vi.stubGlobal('location', { pathname: '/bank/', search: '' });
  const html = await renderPage();
  for (const label of ['복성페이', '<nav>', '<h1 class="bm-title">부스 관리</h1>']) {
    expect(html).toContain(label);
  }
  expect(html).not.toContain('reservations.html');
  expect(html).not.toContain('href="/bank/booth-management.html"');
  expect(html).not.toContain('href="/bank/topup.html"');
});
it('부스 모드에서 예전 부스 예약 주소를 열면 부스 관리를 표시한다', async () => {
  vi.stubGlobal('location', { pathname: '/bank/reservations.html', search: '' });
  const html = await renderPage();
  expect(html).toContain('<h1 class="bm-title">부스 관리</h1>');
  expect(html).not.toContain('내 대기 현황');
});

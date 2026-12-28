import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CouncilWaits, ReservationLookup } from './ReservationLookup';
import { WaitAlertPanel } from '../components/WaitAlerts';

vi.mock("../firestoreClient", () => ({ db:{} }));
vi.mock('../firebase',()=>({functions:{}}));
vi.mock('../app/shared',async()=>({base:'/bank/',councilStaffRoles:(await import('../../../functions/bank/bank-roles.js')).councilStaffRoles}));

describe('내 대기 현황',()=>{
  it('개인 화면을 열면 조회 상태와 알림 안내를 표시한다',()=>{
    const html=renderToStaticMarkup(React.createElement(ReservationLookup,{profile:{role:'member'}}));
    expect(html).toContain('내 대기 현황');
    expect(html).toContain('예약을 불러오는 중입니다.');
    expect(html).toContain('아이폰·아이패드 알림 안내');
    expect(html).toContain('href="/bank/download.html">PWA 다운로드 페이지 바로가기</a>');
  });
  it('학생회 예약별 차례를 표시한다',()=>{
    const rows=[{id:'a',number:'R-1',ahead:0},{id:'b',number:'R-2',ahead:1}];
    const html=renderToStaticMarkup(React.createElement(CouncilWaits,{rows}));
    expect(html).toContain('예약 R-1');
    expect(html).toContain('예약 R-2');
    expect(html).toContain('내 차례입니다');
    expect(html).toContain('앞에 1팀 남았습니다');
  });
  it('알림 설정은 시점을 고르지 않고 켜기 스위치와 안내만 보여 준다',()=>{
    const html=renderToStaticMarkup(React.createElement(WaitAlertPanel,{config:{settings:{enabled:true,extra:[17]}},onSave:()=>{},booths:[]}));
    expect(html).toContain('차례 알림 받기');
    expect(html).toContain('role="switch"');
    expect(html).toContain('부스에서 정한 시점(기본 앞에 1팀)과 내 차례');
    expect(html).not.toContain('17팀 전');
    expect(html).not.toContain('type="number"');
  });
});

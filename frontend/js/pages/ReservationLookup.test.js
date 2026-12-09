import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CouncilWaits, ReservationLookup } from './ReservationLookup';
import { WaitAlerts } from '../components/WaitAlerts';

vi.mock('../firebase',()=>({functions:{}}));
vi.mock('../app/shared',()=>({base:'/bank/'}));

describe('내 대기 현황',()=>{
  it('개인 화면을 열면 체험 대기 부스와 조회 상태를 표시한다',()=>{
    const html=renderToStaticMarkup(React.createElement(ReservationLookup,{profile:{role:'member'}}));
    expect(html).toContain('내 대기 현황');
    expect(html).toContain('체험 대기 중인 부스');
    expect(html).toContain('아이폰·아이패드 알림 안내');
    expect(html).toContain('href="/bank/download.html">PWA 다운로드 페이지 바로가기</a>');
  });
  it('학생회 예약별 차례를 표시하고 부스 알림 설정은 한 번만 제공한다',()=>{
    const rows=[{id:'a',number:'R-1',ahead:0},{id:'b',number:'R-2',ahead:1},{id:'c',number:'R-3',ahead:10},{id:'d',number:'R-4',ahead:11}];
    const html=renderToStaticMarkup(React.createElement(CouncilWaits,{rows,alerts:{settings:{}}}));
    expect(html).toContain('예약 R-1');
    expect(html).toContain('예약 R-2');
    expect(html).toContain('내 차례입니다');
    expect(html).toContain('앞에 1팀 남았습니다. 학생회 부스로 와서 기다려 주세요.');
    expect(html).toContain('앞에 10팀 남았습니다. 학생회 부스로 와서 기다려 주세요.');
    expect(html).toContain('앞에 11팀이 있습니다. 앞에 10팀이 남으면 부스로 와 주세요.');
    expect(html).toContain('앞에 10팀 남을 때(부스로 와서 대기)');
    expect(html.match(/학생회 대기 푸시 알림/g)).toHaveLength(1);
  });
  it('알림 설정은 두 기본 시점과 직접 입력하는 추가 시점을 표시한다',()=>{
    const html=renderToStaticMarkup(React.createElement(WaitAlerts,{config:{settings:{enabled:true,extra:[17,6]}}}));
    expect(html).toContain('앞에 1팀 남을 때, 내 차례가 될 때');
    expect(html).toContain('17팀 전');
    expect(html).toContain('type="number"');
  });
});

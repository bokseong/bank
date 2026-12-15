import {describe,expect,it,vi} from 'vitest';
import {profileAccess,canOpenCouncil} from '../../public/profile-access.js';

describe('예약 운영실의 실시간 권한',()=>{
  it('활성 1·2급 관리자에게만 운영실을 표시한다',()=>{
    for (const role of ['member','teacher','booth_rep','admin3','admin2','field_admin','admin1','admin']) {
      expect(canOpenCouncil({role,status:'active'})).toBe(['admin1','admin','admin2','field_admin'].includes(role));
      expect(canOpenCouncil({role,status:'active'},'settings')).toBe(['admin1','admin'].includes(role));
      expect(canOpenCouncil({role,status:'suspended'})).toBe(false);
    }
    expect(canOpenCouncil({role:'admin1',status:'active',systemMerchant:true})).toBe(false);
    expect(canOpenCouncil(undefined)).toBe(false);
  });
  it('프로필 경로가 바뀌거나 연결이 끊긴 뒤 도착한 이전 응답은 무시한다',()=>{
    const listeners = new Map();
    const doc = (_, ...parts)=>parts.join('/');
    function onSnapshot(path,options,next,error) {
      const stop = vi.fn();
      listeners.set(path,{next,error,stop});
      return stop;
    }
    const receive=vi.fn(),fail=vi.fn();
    const stop=profileAccess({},'demo',{doc,onSnapshot}).watch(receive,fail);
    const route=listeners.get('users/_directory/profileIds/demo');
    const snapshot=(profileId,fromCache=false)=>({data:()=>({profileId}),metadata:{fromCache}});
    route.next(snapshot('admin1-1234',true));
    expect(listeners.size).toBe(1);
    route.next(snapshot('admin1-1234'));
    const old=listeners.get('users/admin1-1234');
    route.next(snapshot('1234'));
    expect(old.stop).toHaveBeenCalledOnce();
    old.next({});
    old.error(new Error('stale'));
    const current=listeners.get('users/1234');
    current.next({});
    route.error(new Error('offline'));
    expect(current.stop).toHaveBeenCalledOnce();
    current.next({});
    stop();
    expect(receive).toHaveBeenCalledOnce();
    expect(fail).toHaveBeenCalledOnce();
  });
});

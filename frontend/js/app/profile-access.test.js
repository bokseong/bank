import {describe,expect,it,vi} from 'vitest';
import {profileAccess,canOpenCouncil,rememberRoute} from '../../public/profile-access.js';

describe('예약 운영실의 실시간 권한',()=>{
  it('활성 관리자·축준위·학생회에게만 운영실을 표시한다',()=>{
    for (const role of ['member','teacher','booth_rep','admin2','admin3','field_admin','admin1','admin']) {
      expect(canOpenCouncil({role,status:'active'})).toBe(['admin1','admin','admin2','admin3','field_admin'].includes(role));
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

it('confirms a speculative route before delivering any profile and discards stale hints',()=>{
  const data=new Map(), calls=[];
  vi.stubGlobal('sessionStorage',{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)});
  try {
    const db={app:{options:{projectId:'test'}}};
    const sdk={doc:(_, ...parts)=>parts.join('/'),onSnapshot(path,opts,next,error){
      const stop=vi.fn();calls.push({path,next,error,stop});return stop;
    }};
    const receive=vi.fn(),fail=vi.fn();
    rememberRoute(db,'demo','1234');
    const stop=profileAccess(db,'demo',sdk).watch(receive,fail);
    calls[0].next({data:()=>({role:'member'})});
    expect(receive).not.toHaveBeenCalled();
    calls[1].next({data:()=>({profileId:'admin1-1234'})});
    expect(calls[0].stop).toHaveBeenCalledOnce();
    expect(calls[2].path).toBe('users/admin1-1234');
    expect(receive).not.toHaveBeenCalled();
    stop();
    const end=profileAccess(db,'demo',sdk).watch(receive,fail);
    expect(calls[3].path).toBe('users/admin1-1234');
    calls[3].next({data:()=>({role:'admin1'})});
    expect(receive).not.toHaveBeenCalled();
    calls[4].next({data:()=>({profileId:'admin1-1234'})});
    expect(receive).toHaveBeenCalledOnce();
    end();
    profileAccess(db,'other',sdk).watch(receive,fail)();
    expect(calls[5].path).toBe('users/_directory/profileIds/other');
    expect(data.size).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

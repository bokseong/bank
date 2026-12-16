import { describe, expect, it, vi } from "vitest";
import { watchMember } from "./memberStream";

const snapshot = (value, fromCache = false) => ({
  data: () => value, exists: () => !!value, metadata: { fromCache },
});
const active = {status:"active", role:"member", balance:1500};
function fixture(bootstrap) {
  const receive = vi.fn(), fail = vi.fn(), listeners = [];
  const sdk = {
    bootstrap,
    doc: (_, ...parts) => parts.join("/"),
    onSnapshot(path, options, next, error) {
      expect(options.includeMetadataChanges).toBe(true);
      const stop = vi.fn();
      listeners.push({path, next, error, stop});
      return stop;
    }
  };
  const stream = watchMember({}, "member-1", sdk, receive, fail);
  return { stream, receive, fail, listeners };
}

describe("회원·운영 설정 실시간 구독", () => {
  it("서버가 확인한 경로, 프로필, 운영 설정만 표시하고 잔액 변경에도 구독을 유지한다", () => {
    const {listeners,receive,stream} = fixture();
    listeners[0].next(snapshot({profileId:"1111"},true));
    expect(listeners).toHaveLength(1);
    listeners[0].next(snapshot({profileId:"2101"}));
    listeners[1].next(snapshot(active,true));
    expect(listeners).toHaveLength(2);
    listeners[1].next(snapshot(active));
    const config = snapshot({systemOpen:false});
    listeners[2].next(snapshot({systemOpen:true},true));
    expect(receive).not.toHaveBeenCalled();
    listeners[2].next(config);
    const updated = snapshot({...active,balance:2000});
    listeners[1].next(updated);
    expect(receive).toHaveBeenLastCalledWith(updated,config);
    expect(listeners.map(l=>l.path)).toEqual(["users/_directory/profileIds/member-1","users/2101","info/site"]);
    stream.stop();
    for (const l of listeners) expect(l.stop).toHaveBeenCalledOnce();
  });

  it.each([undefined, {...active,status:"suspended"}, {...active,withdrawalId:"busy"}, {...active,systemMerchant:true}])(
    "가입 전 또는 회원 전용 접근이 불가능하면 설정을 읽지 않는다 (%o)", data => {
      const {listeners,receive} = fixture();
      listeners[0].next(snapshot(undefined));
      expect(listeners[1].path).toBe("users/member-1");
      const profile = snapshot(data);
      listeners[1].next(profile);
      expect(listeners).toHaveLength(2);
      expect(receive).toHaveBeenCalledWith(profile,undefined);
    });

  it("탈퇴 확인 중 설정을 구독하지 않고 취소하면 다시 연결한다", () => {
    const {stream,listeners,receive,fail} = fixture();
    listeners[0].next(snapshot({profileId:"2101"}));
    listeners[1].next(snapshot(active));
    listeners[2].next(snapshot({systemOpen:true}));
    stream.pauseSite(true);
    expect(listeners[2].stop).toHaveBeenCalledOnce();
    listeners[2].error(Error("late"));
    expect(fail).not.toHaveBeenCalled();
    listeners[1].next(snapshot({...active,withdrawalId:"busy"}));
    stream.pauseSite(false);
    expect(listeners).toHaveLength(3);
    listeners[1].next(snapshot(active));
    expect(listeners[3].path).toBe("info/site");
    const current = snapshot({systemOpen:false});
    listeners[3].next(current);
    expect(receive.mock.lastCall[1]).toBe(current);
    stream.stop();
    receive.mockClear();
    listeners[3].next(snapshot({systemOpen:true}));
    listeners[1].next(snapshot(active));
    expect(receive).not.toHaveBeenCalled();
  });
});

describe("initial member view", () => {
  const first={member:{...active,uid:'member-1'},profileId:'2101',site:{systemOpen:true}};
  it("displays a verified response first and continues to follow balance changes",async()=>{
    const {stream,receive,listeners}=fixture(async()=>first);
    await Promise.resolve();
    expect(receive.mock.lastCall[0].data()).toEqual(first.member);
    await vi.waitFor(()=>expect(listeners.length).toBeGreaterThan(0),{timeout:2000});
    expect(listeners.map(l=>l.path)).toEqual(['users/2101','info/site']);
    listeners.find(l=>l.path==='users/2101').next(snapshot({...active,uid:'member-1',balance:3000}));
    listeners.find(l=>l.path==='info/site').next(snapshot({systemOpen:false}));
    expect(receive.mock.lastCall[0].data().balance).toBe(3000);
    expect(receive.mock.lastCall[1].data().systemOpen).toBe(false);
    stream.stop();
  });
  it("ignores another UID, missing bootstrap and a stopped session",async()=>{
    for(const load of [async()=>({...first,member:{...active,uid:'other'}}),async()=>null,async()=>{throw Error('offline')}]){
      const {stream,receive,listeners}=fixture(load);
      await Promise.resolve();
      expect(receive).not.toHaveBeenCalled();
      expect(listeners).toHaveLength(1);
      stream.stop();
    }
    const {stream,receive,listeners}=fixture(async()=>first);
    stream.stop();
    await Promise.resolve();
    expect(receive).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(0);
  });
});

it('falls back on timeout without overwriting a live snapshot and cancels delayed listeners',async()=>{
  vi.useFakeTimers();
  try {
    let finish;
    const {stream,listeners,receive}=fixture(()=>new Promise(resolve=>{finish=resolve;}));
    await vi.advanceTimersByTimeAsync(1500);
    listeners[0].next(snapshot({profileId:'2101'}));
    listeners[1].next(snapshot(active));
    listeners[2].next(snapshot({systemOpen:true}));
    finish({member:{...active,uid:'member-1'},profileId:'2101',site:{systemOpen:false}});
    await Promise.resolve();
    expect(receive).toHaveBeenCalledOnce();
    stream.stop();
    const next=fixture(async()=>({member:{...active,uid:'member-1'},profileId:'2101',site:{}}));
    await Promise.resolve();
    next.stream.stop();
    await vi.advanceTimersByTimeAsync(31000);
    expect(next.listeners).toHaveLength(0);
    expect(next.fail).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();}
});

it('accepts a late verified view until the fallback actually returns a profile',async()=>{
  vi.useFakeTimers();
  try {
    let finish;
    const {stream,listeners,receive}=fixture(()=>new Promise(resolve=>{finish=resolve;}));
    await vi.advanceTimersByTimeAsync(1500);
    finish({member:{...active,uid:'member-1'},profileId:'2101',site:{systemOpen:true}});
    await Promise.resolve();
    expect(receive).toHaveBeenCalledOnce();
    expect(listeners).toHaveLength(1);
    listeners[0].next(snapshot({profileId:'2101'}));
    listeners[1].next(snapshot({...active,balance:2000}));
    listeners[2].next(snapshot({systemOpen:true}));
    expect(receive.mock.lastCall[0].data().balance).toBe(2000);
    stream.stop();
  } finally {vi.useRealTimers();}
});

it.each(['missing','denied','reused'])('recovers a moved profile (%s) without publishing stale data',async kind=>{
  vi.useFakeTimers();
  try {
    const member={...active,uid:'member-1'};
    const {listeners,stream,receive,fail}=fixture(async()=>({member,profileId:'2101',site:{}}));
    await vi.advanceTimersByTimeAsync(1400);
    const [old,site]=listeners;
    site.next(snapshot({systemOpen:true}));
    old.next(snapshot(member,true));
    expect(receive).toHaveBeenCalledOnce();
    old.next(snapshot(member));
    expect(receive).toHaveBeenCalledTimes(2);
    receive.mockClear();
    if(kind==='denied') old.error({code:'permission-denied'});
    else old.next(snapshot(kind==='missing'?undefined:{...member,uid:'other'}));
    expect(old.stop).toHaveBeenCalledOnce();
    site.next(snapshot({systemOpen:false}));
    old.next(snapshot(member));
    expect(receive).not.toHaveBeenCalled();
    expect(listeners[2].path).toBe('users/_directory/profileIds/member-1');
    listeners[2].next(snapshot({profileId:'admin2-2101'}));
    expect(listeners[3].path).toBe('users/admin2-2101');
    listeners[3].next(snapshot({...member,role:'admin2'}));
    listeners[4].next(snapshot({systemOpen:false}));
    expect(receive.mock.lastCall[0].data().role).toBe('admin2');
    expect(receive.mock.lastCall[1].data().systemOpen).toBe(false);
    expect(fail).not.toHaveBeenCalled();
    stream.stop();
  } finally {vi.useRealTimers();}
});

it('refreshes the balance only once during a slow connection and prefers the live stream',async()=>{
  vi.useFakeTimers();
  try {
    const view=balance=>({member:{...active,uid:'member-1',balance},profileId:'2101',site:{systemOpen:true}});
    const load=vi.fn().mockResolvedValueOnce(view(0)).mockResolvedValue(view(1000));
    const {stream,listeners,receive}=fixture(load);
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(receive.mock.lastCall[0].data().balance).toBe(1000);
    listeners[0].next(snapshot(view(900).member));
    listeners[1].next(snapshot({systemOpen:true}));
    expect(receive.mock.lastCall[0].data().balance).toBe(900);
    stream.stop();
    const fast=fixture(load);
    await vi.advanceTimersByTimeAsync(1400);
    fast.listeners[0].next(snapshot(view(400).member));
    fast.listeners[1].next(snapshot({systemOpen:true}));
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).toHaveBeenCalledTimes(3);
    fast.stream.stop();
  } finally {vi.useRealTimers();}
});

it('coalesces refresh clicks and never lets a stale response replace a newer balance', async()=>{
  vi.useFakeTimers();
  try {
    const view=balance=>({member:{...active,uid:'member-1',balance},profileId:'2101',site:{systemOpen:true}});
    let finish;
    const load=vi.fn().mockResolvedValueOnce(view(0)).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
      .mockResolvedValueOnce(view(1200)).mockResolvedValueOnce({...view(2000),profileId:'other'});
    const {stream,listeners,receive}=fixture(load);
    await vi.advanceTimersByTimeAsync(700);
    const [account,site]=listeners;
    account.next(snapshot(view(10).member));
    expect(receive.mock.lastCall[0].data().balance).toBe(10);
    site.next(snapshot(view(10).site));
    const pending=stream.refresh();
    expect(stream.refresh()).toBe(pending);
    account.next(snapshot(view(1100).member));
    finish(view(100));
    await pending;
    expect(receive.mock.lastCall[0].data().balance).toBe(1100);
    expect(await stream.refresh()).toBe(true);
    site.next(snapshot({systemOpen:false}));
    expect(receive.mock.lastCall[0].data().balance).toBe(1200);
    expect(await stream.refresh()).toBe(false);
    stream.stop();
    expect(await stream.refresh()).toBe(false);
  } finally {vi.useRealTimers();}
});

it('bounds slow-connection retries even if the balance never changes',async()=>{
  vi.useFakeTimers();
  try {
    const load=vi.fn().mockResolvedValue({member:{...active,uid:'member-1'},profileId:'2101',site:{}});
    const {stream}=fixture(load);
    await vi.advanceTimersByTimeAsync(25000);
    expect(load).toHaveBeenCalledTimes(3);
    stream.stop();
  } finally {vi.useRealTimers();}
});

it('renders the server view before the SDK loads and cancels deferred listeners on logout',async()=>{
  vi.useFakeTimers();
  try {
    for (const logout of [true,false]) {
      let resolve;
      const client=new Promise(r=>{resolve=r;});
      const receive=vi.fn(), fail=vi.fn(), stop=vi.fn();
      const onSnapshot=vi.fn(()=>stop);
      const bootstrap=async()=>({profileId:'2101',member:{...active,uid:'member-1'},site:{systemOpen:true}});
      const stream=watchMember({},'member-1',{client,bootstrap},receive,fail);
      await vi.advanceTimersByTimeAsync(650);
      expect(receive).toHaveBeenCalledOnce();
      expect(onSnapshot).not.toHaveBeenCalled();
      if(logout) stream.stop();
      resolve({db:{},doc:(_, ...parts)=>parts.join('/'),onSnapshot});
      await Promise.resolve();
      expect(onSnapshot.mock.calls.map(args=>args[0])).toEqual(logout?[]:['users/2101','info/site']);
      if(!logout) stream.stop();
      expect(stop).toHaveBeenCalledTimes(logout?0:2);
      expect(fail).not.toHaveBeenCalled();
    }
  } finally {vi.useRealTimers();}
});

it('attaches once when the fallback and direct lookup both wait for the client',async()=>{
  vi.useFakeTimers();
  try {
    let load, respond;
    const client=new Promise(resolve=>{load=resolve;});
    const bootstrap=()=>new Promise(resolve=>{respond=resolve;});
    const onSnapshot=vi.fn(()=>vi.fn()), receive=vi.fn();
    const stream=watchMember({},'member-1',{client,bootstrap},receive,vi.fn());
    await vi.advanceTimersByTimeAsync(1600);
    respond({profileId:'2101',member:{...active,uid:'member-1'},site:{}});
    await vi.advanceTimersByTimeAsync(650);
    load({db:{},doc:(_, ...parts)=>parts.join('/'),onSnapshot});
    await Promise.resolve();
    expect(receive).toHaveBeenCalledOnce();
    expect(onSnapshot).toHaveBeenCalledOnce();
    expect(onSnapshot.mock.calls[0][0]).toBe('users/_directory/profileIds/member-1');
    stream.stop();
  } finally {vi.useRealTimers();}
});

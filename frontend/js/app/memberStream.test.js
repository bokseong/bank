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
  it("keeps both burst checks but publishes only wallet changes, including equal-value transactions",async()=>{
    vi.useFakeTimers();
    try {
      const wallet={uid:'member-1',balance:active.balance,balanceVersion:0,lastTransactionId:null};
      const load=vi.fn().mockResolvedValueOnce({...first,connectionBurst:true})
        .mockResolvedValue({profileId:'2101',wallet});
      const {stream,receive,listeners}=fixture(load);
      await vi.advanceTimersByTimeAsync(2650);
      expect(load).toHaveBeenCalledTimes(3);
      expect(receive).toHaveBeenCalledOnce();
      expect(await stream.refresh()).toBe(true);
      expect(receive).toHaveBeenCalledOnce();
      load.mockResolvedValueOnce({profileId:'2101',wallet:{...wallet,balanceVersion:1,lastTransactionId:'free'}});
      expect(await stream.refresh()).toBe(true);
      expect(receive.mock.lastCall[0].data().lastTransactionId).toBe('free');
      expect(receive.mock.lastCall[2]).toBe(false);
      await vi.advanceTimersByTimeAsync(1700);
      listeners[0].next(snapshot({...first.member,role:'teacher'}));
      listeners[1].next(snapshot({systemOpen:false}));
      expect(receive.mock.lastCall[0].data()).toMatchObject({role:'teacher',lastTransactionId:'free'});
      expect(receive.mock.lastCall[1].data().systemOpen).toBe(false);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it("keeps newer wallet data across late snapshots without pinning permissions or blocking debits", async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn().mockResolvedValueOnce({...first,connectionBurst:false}).mockResolvedValue({
        profileId:'2101', wallet:{uid:'member-1',balance:3000,balanceVersion:2,lastTransactionId:'credit'}
      });
      const {stream,listeners,receive} = fixture(load);
      await vi.advanceTimersByTimeAsync(0);
      const [account,site] = listeners;
      site.next(snapshot(first.site));
      expect(await stream.refresh()).toBe(true);
      expect(load).toHaveBeenLastCalledWith({balanceOnly:true});
      account.next(snapshot({...first.member,balanceVersion:1,balance:1000,role:'teacher'}));
      expect(receive.mock.lastCall[0].data()).toMatchObject({role:'teacher',balance:3000,lastTransactionId:'credit'});
      account.next(snapshot({...first.member,balanceVersion:3,balance:0,lastTransactionId:'payment'}));
      await stream.refresh();
      expect(receive.mock.lastCall[0].data()).toMatchObject({balance:0,lastTransactionId:'payment'});
      account.next(snapshot({...first.member,status:'suspended',balanceVersion:1}));
      expect(receive.mock.lastCall[0].data().status).toBe('suspended');
      expect(await stream.refresh()).toBe(false);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it("reads again after an in-flight automatic check, coalescing only repeated clicks", async () => {
    vi.useFakeTimers();
    try {
      let finish;
      const load = vi.fn().mockResolvedValueOnce(first)
        .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
        .mockResolvedValueOnce({profileId:'2101',wallet:{uid:'member-1',balance:2000,balanceVersion:1}});
      const {stream,receive}=fixture(load);
      await vi.advanceTimersByTimeAsync(1900);
      const click=stream.refresh();
      expect(stream.refresh()).toBe(click);
      expect(load).toHaveBeenCalledTimes(2);
      finish(first);
      expect(await click).toBe(true);
      expect(load).toHaveBeenCalledTimes(3);
      expect(receive.mock.lastCall[0].data()).toMatchObject({balance:2000,role:'member'});
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it("marks cached listeners offline without replacing confirmed data", async () => {
    vi.useFakeTimers();
    try {
      const {stream,listeners,receive}=fixture(async()=>({...first,connectionBurst:false}));
      await vi.advanceTimersByTimeAsync(0);
      const [account,site] = listeners;
      const doc = {...snapshot(first.member),ref:{}}, config = {...snapshot(first.site),ref:{}};
      account.next(doc);
      site.next(config);
      account.next(snapshot({...first.member,balance:0},true));
      expect(receive).toHaveBeenLastCalledWith(doc,config,false);
      site.next(snapshot({},true));
      account.next(doc);
      expect(receive).toHaveBeenLastCalledWith(doc,config,false);
      site.next(config);
      expect(receive).toHaveBeenLastCalledWith(doc,config);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it("starts immediately under normal load and cancels pending work on logout", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const normal = fixture(async () => ({...first, connectionBurst:false}));
      const busy = fixture(async () => ({...first, connectionBurst:true}));
      const cancelled = fixture(async () => ({...first, connectionBurst:true}));
      await vi.advanceTimersByTimeAsync(0);
      expect(normal.listeners.map(l => l.path)).toEqual(["users/2101", "info/site"]);
      expect(busy.receive).toHaveBeenCalledOnce();
      expect(busy.listeners).toHaveLength(0);
      cancelled.stream.stop();
      normal.stream.stop();
      await vi.advanceTimersByTimeAsync(3800);
      expect(busy.listeners.map(l => l.path)).toEqual(["users/2101", "info/site"]);
      expect(cancelled.listeners).toHaveLength(0);
      busy.stream.stop();
      await vi.advanceTimersByTimeAsync(31000);
      expect(busy.fail).not.toHaveBeenCalled();
      expect(cancelled.fail).not.toHaveBeenCalled();
    } finally { random.mockRestore(); vi.useRealTimers(); }
  });

  it("refreshes a burst balance before connecting and skips the second read on change", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const updated = {...first, member:{...first.member,balance:2500}};
      const load = vi.fn().mockResolvedValueOnce({...first, connectionBurst:true}).mockResolvedValue(updated);
      const {stream, listeners, receive} = fixture(load);
      await vi.advanceTimersByTimeAsync(1700);
      expect(receive.mock.lastCall[0].data().balance).toBe(2500);
      expect(receive.mock.lastCall[2]).toBe(false);
      expect(load).toHaveBeenCalledTimes(2);
      expect(listeners).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1100);
      expect(listeners.map(l=>l.path)).toEqual(["users/2101","info/site"]);
      listeners[0].next(snapshot({...first.member,balance:3500}));
      listeners[1].next(snapshot(first.site));
      expect(receive.mock.lastCall[0].data().balance).toBe(3500);
      stream.stop();
    } finally { random.mockRestore(); vi.useRealTimers(); }
  });

  it.each([0, 0.5, 0.9])("opens moderate-burst listeners while a wallet read is pending (%s)", async fraction => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(fraction);
    try {
      let finish;
      const load = vi.fn().mockResolvedValueOnce({...first, connectionBurst:true, moderateBurst:true})
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const {stream, listeners, receive} = fixture(load);
      const opening = 850 + fraction*1500;
      await vi.advanceTimersByTimeAsync(opening-1);
      expect(load).toHaveBeenCalledTimes(2);
      expect(listeners).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(listeners.map(l=>l.path)).toEqual(["users/2101","info/site"]);
      listeners[0].next(snapshot({...first.member,balance:2400,balanceVersion:2}));
      listeners[1].next(snapshot(first.site));
      finish(first);
      await vi.advanceTimersByTimeAsync(5500);
      expect(receive.mock.lastCall[0].data().balance).toBe(2400);
      expect(load).toHaveBeenCalledTimes(2);
      stream.stop();
    } finally { random.mockRestore(); vi.useRealTimers(); }
  });

  it.each([0, 0.5, 0.9])("stagger listeners after the second burst check (%s)", async fraction => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(fraction);
    try {
      const load = vi.fn().mockResolvedValue({...first, connectionBurst:true});
      const {stream, listeners} = fixture(load);
      const opening = 2800 + fraction*1500;
      await vi.advanceTimersByTimeAsync(opening-1);
      expect(listeners).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(load).toHaveBeenCalledTimes(3);
      expect(listeners.map(l=>l.path)).toEqual(["users/2101","info/site"]);
      await vi.advanceTimersByTimeAsync(5400);
      expect(listeners).toHaveLength(2);
      stream.stop();
    } finally { random.mockRestore(); vi.useRealTimers(); }
  });

  it("opens both listeners by the burst deadline even if the balance check stalls", async () => {
    vi.useFakeTimers();
    try {
      let finish;
      const load = vi.fn().mockResolvedValueOnce({...first, connectionBurst:true})
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const {stream, listeners, receive} = fixture(load);
      await vi.advanceTimersByTimeAsync(5400);
      expect(listeners.map(l=>l.path)).toEqual(["users/2101","info/site"]);
      listeners[0].next(snapshot({...first.member,balance:4000}));
      listeners[1].next(snapshot(first.site));
      finish(first);
      await vi.advanceTimersByTimeAsync(5000);
      expect(listeners).toHaveLength(2);
      expect(receive.mock.lastCall[0].data().balance).toBe(4000);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it.each(["verified", "suspended", "logout", "timeout", "live"])(
    "guards a slow stream with one verified refresh (%s)", async mode => {
      vi.useFakeTimers();
      try {
        const load = vi.fn().mockResolvedValue(first);
        const {stream, listeners, receive, fail} = fixture(load);
        await vi.advanceTimersByTimeAsync(29000);
        const slow = ["timeout","logout","live"].includes(mode);
        let finish;
        if (slow) load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        else if (mode === "suspended") load.mockResolvedValueOnce({...first, member:{...first.member,status:"suspended"}});
        await vi.advanceTimersByTimeAsync(1000);
        expect(load).toHaveBeenCalledTimes(4);
        if (mode === "live") {
          listeners[0].next(snapshot({...first.member, balance:3000}));
          listeners[1].next(snapshot(first.site));
        }
        if (mode === "logout") stream.stop();
        if (slow) {
          await vi.advanceTimersByTimeAsync(5100);
          finish(first);
          await vi.advanceTimersByTimeAsync(0);
        }
        if (mode === "live") expect(receive.mock.lastCall[0].data().balance).toBe(3000);
        if (mode === "verified") {
          expect(fail).not.toHaveBeenCalled();
          expect(receive.mock.lastCall[2]).toBe(false);
        }
        if (mode === "suspended") expect(fail).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(30000);
        expect(fail).toHaveBeenCalledTimes(["logout","live"].includes(mode) ? 0 : 1);
        stream.stop();
      } finally { vi.useRealTimers(); }
    }
  );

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

it.each(['verified','invalid','paused','logout'])('chooses a single route when the SDK loads after fallback (%s)',async mode=>{
  vi.useFakeTimers();
  try {
    let load, respond;
    const client=new Promise(resolve=>{load=resolve;});
    const waits=vi.spyOn(client,'then');
    const bootstrap=()=>new Promise(resolve=>{respond=resolve;});
    const onSnapshot=vi.fn(()=>vi.fn()), receive=vi.fn();
    const stream=watchMember({},'member-1',{client,bootstrap},receive,vi.fn());
    await vi.advanceTimersByTimeAsync(1600);
    respond({profileId:mode==='invalid'?'bad/path':'2101',member:{...active,uid:'member-1'},site:{}});
    await vi.advanceTimersByTimeAsync(650);
    if (mode==='paused') stream.pauseSite(true);
    if (mode==='logout') stream.stop();
    load({db:{},doc:(_, ...parts)=>parts.join('/'),onSnapshot});
    await Promise.resolve();
    expect(receive).toHaveBeenCalledOnce();
    expect(waits).toHaveBeenCalledOnce();
    const paths=mode==='logout'?[]:['users/_directory/profileIds/member-1'];
    expect(onSnapshot.mock.calls.map(args=>args[0])).toEqual(paths);
    stream.stop();
  } finally {vi.useRealTimers();}
});

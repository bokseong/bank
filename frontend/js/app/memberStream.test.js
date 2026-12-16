import { describe, expect, it, vi } from "vitest";
import { watchMember } from "./memberStream";

const snapshot = (value, fromCache = false) => ({
  data: () => value, exists: () => !!value, metadata: { fromCache },
});
const active = {status:"active", role:"member", balance:1500};
function fixture() {
  const receive = vi.fn(), fail = vi.fn(), listeners = [];
  const sdk = {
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

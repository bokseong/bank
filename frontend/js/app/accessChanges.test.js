import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppCheckGuidance } from "../components/AppCheckNotice";
import { expect, it, vi } from "vitest";
import { applyAccessChanges, runAccessChange } from "./accessChanges";
import { appCheckNotice } from "./appCheckNotice";

it("중복 클릭은 건너뛰고 성공·실패 후 잠금을 해제한다", async () => {
  const lock = {current:false}, busy = vi.fn();
  let finish;
  const save = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const first = runAccessChange(lock,busy,save);
  expect(await runAccessChange(lock,busy,save)).toBe(false);
  expect(save).toHaveBeenCalledTimes(1);
  finish(true);
  expect(await first).toBe(true);
  await expect(runAccessChange(lock,busy,async () => { throw Error("network"); })).rejects.toThrow("network");
  expect(lock.current).toBe(false);
  expect(busy.mock.calls.flat()).toEqual([true,false,true,false]);
});

it("서버 응답으로 변경 대상만 갱신하고 부스 모드와 교사 표시를 정리한다", () => {
  const old = {id:"a",role:"teacher",isTeacher:true,balance:300,status:"suspended",boothSession:{}};
  const other = {id:"b",role:"member"};
  const changes=[{uid:"a",role:"member",status:"suspended",clearSession:true}];
  const rows=applyAccessChanges([old,other],changes,[old]);
  expect(rows[0]).toEqual({id:"a",role:"member",isTeacher:false,balance:300,status:"suspended"});
  expect(rows[1]).toBe(other);
  expect(rows).toHaveLength(2);
  expect(old.role).toBe("teacher");
});

it("App Check가 반환한 시간만 표시하고 로그인 오류는 구분한다", () => {
  for (const [time,seconds] of [["01d:00m:00s",86400],["23h:59m:58s",86398],["02m:01s",121]]) {
    expect(appCheckNotice({code:"appCheck/throttled",customData:{time,httpStatus:403}},0))
      .toMatchObject({until:seconds*1000,status:403});
  }
  expect(appCheckNotice({code:"appCheck/initial-throttle"}).until).toBeNull();
  expect(appCheckNotice({code:"auth/internal-error"})).toBeNull();
});

it("제한된 경우에만 직접 다시 열기를 대기 시간보다 먼저 안내한다",()=>{
  const render=code=>renderToStaticMarkup(createElement(AppCheckGuidance,{
    notice:appCheckNotice({code,customData:{time:'01d'}},0),remaining:86400
  }));
  const html=render('appCheck/throttled');
  expect(html).toContain('거래 내역을 먼저');
  expect(html).toMatch(/현재 화면.*다른 네트워크.*화면 다시 열기.*예상 대기 시간/);
  expect(render('appCheck/fetch-network-error')).not.toContain('화면 다시 열기');
});

import { describe, expect, it } from "vitest";
import { bingoOperatorRoles, donationOperatorRoles, creditOperatorRoles, boothStaffScope, passedBoothChallenge, autoTopupRoles, canCreditRole, normalizeRole, paymentRoles } from "../../../functions/bank/bank-roles.js";

describe("복성페이 등급별 권한", () => {
  it("이전 등급 명칭도 같은 결제·자동 충전 정책을 적용한다", () => {
    for (const [old, current] of [["class_rep", "booth_rep"], ["student", "member"], ["booth", "shop"], ["admin", "admin1"], ["field_admin", "support"], ["admin2", "support"], ["admin3", "council"]]) {
      expect(normalizeRole(old)).toBe(current);
      expect(paymentRoles.includes(normalizeRole(old))).toBe(paymentRoles.includes(current));
    }
    expect(autoTopupRoles.includes(normalizeRole("student"))).toBe(true);
    for (const invalid of [null, undefined, "", "unknown"]) {
      expect(paymentRoles.includes(normalizeRole(invalid))).toBe(false);
    }
  });
  it("수동 충전은 담당 관리자 등급과 대상 등급을 함께 확인한다", () => {
    const roles = ["member", "booth_rep", "shop", "field_admin", "council", "admin1", "deposit_checker"];
    for (const actor of roles) {
      const targets = roles.filter(recipient => canCreditRole(actor, recipient));
      expect(targets).toEqual(actor === "admin1" ? roles.slice(0, 6).filter(role=>role !== "shop") : []);
    }
    expect(canCreditRole("admin", "student")).toBe(true);
    expect(normalizeRole("support")).toBe("support");
    expect(canCreditRole("support", "booth")).toBe(false);
  });
});

describe('근무 부스와 재인증', () => {
  const auth = {uid:'rep', token:{auth_time:102}};
  const booth = {managerUids:['rep']};
  const scope = (changes, room='class-1-2') => boothStaffScope({status:'active', ...changes},auth,booth,room);
  it('축준위와 학생회는 학생회 부스만 운영한다', () => {
    for (const [room,expected] of [['class-1-2',null],['council','worker'],['council-photo','manager'],['council-keyring','manager'],['council-donate',null]]) {
      expect(scope({role:'field_admin',workBooth:'class-1-2'},room)).toBe(expected);
      expect(scope({role:'support',workBooth:'class-1-2'},room)).toBe(expected);
      expect(scope({role:'council'},room)).toBe(expected);
      for (const role of ['member','deposit_checker']) {
        expect(scope({role,workBooth:room},room)).toBeNull();
      }
    }
    expect(scope({role:'field_admin',workBooth:'council'})).toBeNull();
    expect(scope({role:'admin1',status:'suspended'})).toBeNull();
  });
  it('부스 대표는 현재 인증 세션과 배정 부스가 모두 일치해야 한다', () => {
    const rep = {role:'booth_rep',boothSession:{authTime:102,boothId:'class-1-2'}};
    expect(scope(rep)).toBe('manager');
    expect(scope(rep,'class-2-1')).toBeNull();
    expect(scope({role:'booth_rep'})).toBeNull();
    expect(scope({...rep,boothSession:{...rep.boothSession,authTime:101}})).toBeNull();
    expect(boothStaffScope({...rep,status:'active'},auth,{managerUids:[]},'class-1-2')).toBeNull();
  });
  it('재인증은 요청한 부스에서 발급 후 5분 안에 새로운 인증으로 완료해야 한다', () => {
    const c = {previous:99, since:100500, boothId:'a'};
    expect(passedBoothChallenge(c,'a',101,102000)).toBe(true);
    expect(passedBoothChallenge(c,'b',101,102000)).toBe(false);
    expect(passedBoothChallenge(c,'a',100,102000)).toBe(false);
    expect(passedBoothChallenge(c,'a',101,400501)).toBe(false);
    expect(passedBoothChallenge(null,'a',101,102000)).toBe(false);
  });
});

it('학생회는 축준위 운영 권한과 행사 운영 권한을 함께 갖고 수동 충전은 관리자만 한다', () => {
  expect(donationOperatorRoles).toEqual(['admin1','support','council']);
  expect(bingoOperatorRoles).toEqual(['admin1','council']);
  expect(creditOperatorRoles).toEqual(['admin1']);
  expect(boothStaffScope({role:'council',status:'suspended'}, {uid:'staff'}, {}, 'council')).toBeNull();
});

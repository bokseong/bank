import { describe, expect, it } from "vitest";
import { autoTopupRoles, canCreditRole, normalizeRole, paymentRoles } from "../../../functions/bank-roles.js";

describe("축제은행 등급별 권한", () => {
  it("이전 등급 명칭도 같은 결제·자동 충전 정책을 적용한다", () => {
    for (const [old, current] of [["student", "member"], ["booth", "shop"], ["admin", "admin1"]]) {
      expect(normalizeRole(old)).toBe(current);
      expect(paymentRoles.includes(normalizeRole(old))).toBe(paymentRoles.includes(current));
    }
    expect(autoTopupRoles.includes(normalizeRole("student"))).toBe(true);
    for (const invalid of [null, undefined, "", "unknown"]) {
      expect(paymentRoles.includes(normalizeRole(invalid))).toBe(false);
    }
  });
  it("수동 충전은 담당 관리자 등급과 대상 등급을 함께 확인한다", () => {
    const roles = ["member", "class_rep", "shop", "admin2", "admin1", "deposit_checker"];
    for (const actor of roles) {
      const targets = roles.filter(recipient => canCreditRole(actor, recipient));
      expect(targets).toEqual(actor === "admin1" ? roles.slice(0, 5) : actor === "admin2" ? roles.slice(0, 3) : []);
    }
    expect(canCreditRole("admin", "student")).toBe(true);
    expect(canCreditRole("admin2", "booth")).toBe(true);
  });
});

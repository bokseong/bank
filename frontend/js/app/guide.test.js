import { describe, expect, it } from "vitest";
import { guideHref } from "./guide";

describe("guideHref", () => {
  it("일반회원은 화면에 맞는 일반 회원용 절을 연다", () => {
    expect(guideHref("index.html", "member")).toBe("guide/#home");
    expect(guideHref("topup.html", "member")).toBe("guide/#topup");
    expect(guideHref("history.html", "teacher")).toBe("guide/#refund");
  });
  it("운영 계정은 운영 화면과 홈에서 운영 설명서를 연다", () => {
    expect(guideHref("index.html", "admin2")).toBe("guide/staff.html#roles");
    expect(guideHref("deposit.html", "deposit_checker")).toBe("guide/staff.html#deposit");
    expect(guideHref("admin.html", "admin1")).toBe("guide/staff.html#admin");
    expect(guideHref("booth-management.html", "booth_rep")).toBe("guide/staff.html#boothmode");
    expect(guideHref("booth-management.html", "admin2")).toBe("guide/staff.html#qr");
  });
  it("운영 계정도 개인 기능 화면에서는 일반 회원용 절을 연다", () => {
    expect(guideHref("topup.html", "booth_rep")).toBe("guide/#topup");
    expect(guideHref("settings.html", "admin1")).toBe("guide/#settings");
  });
  it("부스 모드에서는 현장 결제와 예약 처리 절을 연다", () => {
    expect(guideHref("index.html", "booth_rep", { shopMode: true })).toBe("guide/staff.html#qr");
    expect(guideHref("reservations.html", "booth_rep", { shopMode: true })).toBe("guide/staff.html#resv");
  });
  it("표에 없는 화면은 설명서 처음을 연다", () => {
    expect(guideHref("unknown.html", "member")).toBe("guide/");
    expect(guideHref("unknown.html", "admin3")).toBe("guide/staff.html");
  });
});

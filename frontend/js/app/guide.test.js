import { describe, expect, it } from "vitest";
import { guideHref } from "./guide";

describe("guideHref", () => {
  it("일반회원은 화면에 맞는 일반 회원용 절을 연다", () => {
    expect(guideHref("index.html", "member")).toBe("guide/#home");
    expect(guideHref("topup.html", "member")).toBe("guide/#topup");
    expect(guideHref("history.html", "teacher")).toBe("guide/#refund");
  });
  it("운영 계정은 운영 화면과 홈에서 운영 설명서를 연다", () => {
    expect(guideHref("index.html", "support")).toBe("guide/staff.html#roles");
    expect(guideHref("deposit.html", "deposit_checker")).toBe("guide/staff.html#deposit");
    expect(guideHref("admin.html", "admin1")).toBe("guide/staff.html#admin");
  });
  it("부스 대표는 어느 화면에서든 일반 회원용을 연다", () => {
    expect(guideHref("index.html", "booth_rep")).toBe("guide/#home");
    expect(guideHref("topup.html", "booth_rep")).toBe("guide/#topup");
    expect(guideHref("booth-management.html", "booth_rep")).toBe("guide/#boothmode");
  });
  it("운영 계정도 개인 기능 화면에서는 일반 회원용 절을 연다", () => {
    expect(guideHref("settings.html", "admin1")).toBe("guide/#settings");
  });
  it("부스 화면은 등급과 관계없이 일반 회원용 '부스 대표라면'을 연다", () => {
    expect(guideHref("booth-management.html", "support")).toBe("guide/#boothmode");
    expect(guideHref("booth.html", "admin1")).toBe("guide/#qr");
  });
  it("부스 모드(상점 화면)에서는 그 화면의 부스 운영 절을 연다", () => {
    expect(guideHref("booth-management.html", "booth_rep", { shopMode: true })).toBe("guide/#boothmode");
    expect(guideHref("reservations.html", "admin1", { shopMode: true })).toBe("guide/#resv");
    expect(guideHref("index.html", "booth_rep", { shopMode: true })).toBe("guide/#booth");
  });
  it("표에 없는 화면은 설명서 처음을 연다", () => {
    expect(guideHref("unknown.html", "member")).toBe("guide/");
    expect(guideHref("unknown.html", "council")).toBe("guide/staff.html");
  });
});

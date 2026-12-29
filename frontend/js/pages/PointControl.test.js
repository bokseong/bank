import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PointControl, searchRecipients } from "./PointControl";

vi.mock("../firestoreClient", () => ({ db:{} }));
vi.mock("../firebase", () => ({ auth:{}, db:{}, functions:{} }));

it.each([["admin1",true],["admin2",false],["admin3",false]])(
  "%s 충전 정정 메뉴 표시 여부",
  (role,visible)=>{
    const markup=renderToStaticMarkup(React.createElement(PointControl,{profile:{id:"demo",role},config:{topupEnabled:true}}));
    if (!visible) { expect(markup).toBe(""); return; }
    expect(markup.includes("충전 정정")).toBe(visible);
    expect(markup).toContain("충전 확인 및 저장");
    expect(markup).toContain("학번 또는 이름 검색");
    expect(markup.match(/role="combobox"/g)).toHaveLength(2);
    expect(markup).toContain('id="correction-search"');
    expect(markup).toMatch(/<button type="button" class="secondary">충전 내역 조회/);
    expect(markup).not.toMatch(/id="recipient-search"[^>]+(?:inputMode="numeric"|maxLength="4")/i);
    expect(markup).not.toContain("<select");
    expect(markup).toMatch(/<button disabled="">충전 확인 및 저장/);
    expect(markup).toContain("50,000원");
  }
);

it("학번 앞자리와 이름 일부로 검색하고 학번 없는 교사와 동명이인을 구분한다", () => {
  const student = { id: "s1", studentId: "1101", name: "김예시" };
  const other = { id: "s2", studentId: "1102", name: "이학생" };
  const teacher = { id: "t1", studentId: "", name: "김예시" };
  const users = [other, student, teacher];
  expect(searchRecipients(users, "110")).toEqual([student, other]);
  expect(searchRecipients(users, "1101")).toEqual([student]);
  expect(searchRecipients(users, " 예시 ")).toEqual([teacher, student]);
  expect(searchRecipients(users, "이학생")).toEqual([other]);
  expect(searchRecipients(users, "11010")).toEqual([]);
  expect(searchRecipients(users, "  ")).toEqual([]);
});

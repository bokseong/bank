import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PointControl } from "./PointControl";

vi.mock("../firestoreClient", () => ({ db:{} }));
vi.mock("../firebase", () => ({ auth:{}, db:{}, functions:{} }));

it.each([["admin1",true],["admin2",false],["admin3",false]])(
  "%s 충전 정정 메뉴 표시 여부",
  (role,visible)=>{
    const markup=renderToStaticMarkup(React.createElement(PointControl,{profile:{id:"demo",role},config:{topupEnabled:true}}));
    expect(markup.includes("충전 정정")).toBe(visible);
    expect(markup).toContain("충전 확인 및 저장");
    expect(markup).toContain("학번 검색");
    expect(markup.match(/role="combobox"/g)).toHaveLength(1);
    expect(markup).toMatch(/id="recipient-search"[^>]+inputMode="numeric"[^>]+maxLength="4"/i);
    expect(markup).not.toContain("이름·학번 검색");
    expect(markup).not.toContain("<select");
    expect(markup).toMatch(/<button disabled="">충전 확인 및 저장/);
    expect(markup).toContain(role==="admin1" ? "50,000원" : "40,000원");
  }
);

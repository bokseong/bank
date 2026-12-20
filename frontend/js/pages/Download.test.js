import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { base } from "../app/shared";
import { useSession } from "../app/useSession";
import { DownloadPage } from "./Download";

vi.mock("../firestoreClient", () => ({ db:{} }));
vi.mock("../firebase", () => ({ auth: {}, db: {}, functions: {} }));
vi.mock("../app/useSession", () => ({ useSession: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const member = ["index.html", "reservation/", "topup.html", "history.html", "about.html#contact"];
const admin = ["index.html", "admin.html", "points.html", "history.html", "settings.html"];
const booth = ["index.html", "reservations.html"];

it.each([
  [null, true, ["index.html"]],
  [{ role: "teacher" }, true, member],
  [{ role: "member" }, true, member],
  [{ role: "booth_rep" }, true, member],
  [{ role: "booth_rep", boothSession: {} }, true, [...booth,"about.html#contact"]],
  [{ role: "admin1", boothSession: {} }, true, booth],
  [{ role: "admin2" }, true, admin.map(x => x === "points.html" ? "reservation/admin.html" : x)],
  [{ role: "admin3" }, true, admin.map(x => x === "points.html" ? "bingo-officer.html" : x)],
  [{ role: "deposit_checker" }, true, ["index.html", "deposit.html", "settings.html"]],
  [{ role: "admin1" }, false, admin],
  [{ role: "member" }, false, ["index.html"]],
  [{ role: "admin1", status: "inactive" }, true, ["index.html"]],
])("다운로드 페이지의 계정 %j, 운영 상태 %s에 맞는 메뉴를 표시한다", (profile, systemOpen, links) => {
  vi.stubGlobal("window", {});
  useSession.mockReturnValue({ profile: profile && { status: "active", ...profile }, config: { systemOpen } });
  const html = renderToStaticMarkup(React.createElement(DownloadPage));
  expect(useSession).toHaveBeenCalledWith({ publicPage: true });
  expect(html).toContain("웹 앱 설치");
  const nav = html.match(/<nav\b[^>]*>(.*?)<\/nav>/s)[1];
  expect([...nav.matchAll(/href="([^"]+)"/g)].map(match => match[1])).toEqual(links.map(link => base + link));
});

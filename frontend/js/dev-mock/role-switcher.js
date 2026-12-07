// 미리보기 모드 표시와 등급 전환 선택칸. 실제 사이트에는 포함되지 않는다.
import { ROLE } from "./data.js";

const ROLES = [["member", "일반회원"], ["shop", "상점"], ["admin2", "2급 관리자"], ["admin1", "1급 관리자"], ["deposit_checker", "입금 확인"]];
const box = document.createElement("label");
box.style.cssText = "position:fixed;bottom:84px;left:50%;transform:translateX(-50%);opacity:.9;z-index:9999;display:flex;align-items:center;gap:4px;margin:0;padding:3px 6px;border-radius:8px;background:#111c;color:#fff;font:700 11px/1 sans-serif";
box.innerHTML = `미리보기 <select style="margin:0;width:auto;padding:2px;border-radius:5px;font:inherit">${ROLES.map(([v, l]) => `<option value="${v}" ${v === ROLE ? "selected" : ""}>${l}</option>`).join("")}</select>`;
box.querySelector("select").addEventListener("change", (e) => {
  const url = new URL(location.href);
  url.searchParams.set("role", e.target.value);
  location.href = url.toString();
});
document.addEventListener("DOMContentLoaded", () => document.body.append(box));
if (document.body) document.body.append(box);

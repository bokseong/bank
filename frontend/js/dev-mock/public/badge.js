// 미리보기 모드 표시와 가짜 데이터 초기화 버튼.
import { reset } from "./backend.js";
import { ROLE, ROLES, switchRole } from "./role.js";
const box = document.createElement("div");
box.style.cssText = "white-space:nowrap;position:fixed;z-index:9999;left:50%;transform:translateX(-50%);bottom:calc(8px + env(safe-area-inset-bottom));display:flex;align-items:center;gap:6px;padding:4px 6px 4px 12px;border-radius:99px;background:#18284ae6;color:#fff;font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 4px 14px #18284a40";
const label = document.createElement("span");
label.textContent = "미리보기 · 가짜 데이터";
const role = document.createElement("select");
role.setAttribute("aria-label", "미리보기 등급");
role.style.cssText = "min-height:32px;border:0;border-radius:99px;padding:0 8px;font:inherit;color:#18284a;background:#fff";
role.innerHTML = ROLES.map(([value, text]) => `<option value="${value}" ${value === ROLE ? "selected" : ""}>${text}</option>`).join("");
role.onchange = () => { sessionStorage.removeItem("dev-mock-public-signed-out"); switchRole(role.value); };
const button = document.createElement("button");
button.type = "button"; button.textContent = "초기화";
button.style.cssText = "min-height:32px;border:0;border-radius:99px;padding:0 12px;font:inherit;color:#18284a;background:#ffc83d;cursor:pointer";
button.onclick = () => { reset(); ["bokseong-reservation-sessions-v2", "bokseong-reservation-session-v1"].forEach((key) => localStorage.removeItem(key)); const url = new URL(location.href); url.searchParams.delete("role"); location.replace(url); };
box.append(label, role, button);
// 예약 신청 화면은 아래에 장바구니 바가 고정돼 있어 그 위로 올린다.
const mount = () => { if (document.body.classList.contains("kiosk-page")) box.style.bottom = "calc(92px + env(safe-area-inset-bottom))"; document.body.append(box); };
if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);

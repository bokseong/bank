// 미리보기 모드 전용: 은행·학생회 먹거리 부스·부스 지도가 함께 쓰는 등급.
// 고른 등급은 이 브라우저(localStorage)에 저장돼 다른 화면으로 넘어가도 그대로 유지된다.
const KEY = "dev-mock-role";

// 은행 등급(frontend/js/app/shared.js의 roles)과 같은 순서·이름을 쓴다.
export const ROLES = [["member", "일반회원"], ["teacher", "교사"], ["booth_rep", "부스 대표"], ["shop", "상점"], ["admin1", "관리자"], ["support", "축준위"], ["council", "학생회"], ["deposit_checker", "입금 확인"]];
const valid = (role) => ROLES.some(([value]) => value === role);
// 예전 미리보기 주소와 저장값(?role=admin|staff|out|field_admin|class_rep)도 새 등급으로 바꿔 받는다.
const LEGACY = { admin2: "support", admin3: "council", admin: "admin1", staff: "support", out: "member", field_admin: "support", class_rep: "booth_rep", student: "member", booth: "shop" };

function read() {
  const param = new URLSearchParams(location.search).get("role");
  const picked = valid(param) ? param : LEGACY[param];
  if (picked) localStorage.setItem(KEY, picked);
  const stored = localStorage.getItem(KEY);
  const saved = valid(stored) ? stored : LEGACY[stored];
  if (saved && saved !== stored) localStorage.setItem(KEY, saved);
  return picked || saved || "member";
}

export const ROLE = read();

// 등급을 바꾸고 주소의 ?role=을 지운 채 다시 연다(남아 있으면 저장값보다 먼저 읽힌다).
export function switchRole(next) {
  localStorage.setItem(KEY, next);
  const url = new URL(location.href);
  url.searchParams.delete("role");
  location.replace(url);
}

// 학생회 먹거리 부스 예약 서버의 직원 등급(functions/reservation/index.js의 getProfile과 같은 규칙):
// 관리자 → admin(예약 운영실), 축준위·학생회 → staff(학생회 예약 운영), 부스 대표 → 배정 부스 관리자(member), 그 밖 → 직원 아님
export const STAFF_ROLE = { admin1: "admin", support: "staff", council: "staff", booth_rep: "member" }[ROLE] || "out";

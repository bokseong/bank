// 미리보기 모드 전용: 은행·학생회 부스·부스 지도가 함께 쓰는 등급.
// 고른 등급은 이 브라우저(localStorage)에 저장돼 다른 화면으로 넘어가도 그대로 유지된다.
const KEY = "dev-mock-role";

export const ROLES = [["member", "일반회원"], ["shop", "상점"], ["admin2", "2급 관리자"], ["admin1", "1급 관리자"], ["deposit_checker", "입금 확인"]];
const valid = (role) => ROLES.some(([value]) => value === role);
// 예전 학생회 부스 미리보기 주소(?role=admin|staff|out)도 받는다.
const LEGACY = { admin: "admin1", staff: "admin2", out: "member" };

function read() {
  const param = new URLSearchParams(location.search).get("role");
  const picked = valid(param) ? param : LEGACY[param];
  if (picked) localStorage.setItem(KEY, picked);
  const saved = localStorage.getItem(KEY);
  return picked || (valid(saved) ? saved : "member");
}

export const ROLE = read();

// 등급을 바꾸고 주소의 ?role=을 지운 채 다시 연다(남아 있으면 저장값보다 먼저 읽힌다).
export function switchRole(next) {
  localStorage.setItem(KEY, next);
  const url = new URL(location.href);
  url.searchParams.delete("role");
  location.replace(url);
}

// 학생회 부스 예약 서버의 직원 등급: 1급 관리자 → admin, 2급 관리자 → staff, 상점 → 부스 담당자(member), 그 밖 → 로그인 안 함
export const STAFF_ROLE = { admin1: "admin", admin2: "staff", shop: "member" }[ROLE] || "out";

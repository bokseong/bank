// 상단 '도움말' 버튼이 여는 사용 설명서 주소(frontend/public/guide/).
// 화면마다 그 화면을 설명하는 절(#id)로 바로 연다.
// 부스 대표는 부스 모드를 포함해 일반 회원용 설명서를 연다.
export const GUIDE_STAFF_ROLES = Object.freeze(["admin1", "admin2", "admin3", "deposit_checker"]);

// member: 일반 회원용(guide/index.html)의 절, staff: 운영 설명서(guide/staff.html)의 절
const sections = {
  "index.html": { member: "home", staff: "roles" },
  "wallet.html": { member: "home" },
  "signup.html": { member: "login" },
  "topup.html": { member: "topup" },
  "payment.html": { member: "pay" },
  "history.html": { member: "refund" },
  "reservations.html": { member: "wait" },
  "bingo.html": { member: "bingo" },
  "settings.html": { member: "settings" },
  "admin.html": { staff: "admin" },
  "points.html": { staff: "points" },
  "deposit.html": { staff: "deposit" },
  "booth-management.html": { staff: "qr" },
  "booth.html": { staff: "qr" },
  "bingo-officer.html": { staff: "officer" },
};

export function guideHref(page, role, { shopMode = false } = {}) {
  // 부스 모드(상점 화면)도 일반 회원용 설명서 처음으로 연다.
  if (shopMode) return "guide/";
  const entry = sections[page] || {};
  const staff = GUIDE_STAFF_ROLES.includes(role);
  if (staff && entry.staff) return `guide/staff.html#${entry.staff}`;
  if (entry.member) return `guide/#${entry.member}`;
  return staff ? "guide/staff.html" : "guide/";
}

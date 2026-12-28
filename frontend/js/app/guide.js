// 상단 '도움말' 버튼이 여는 사용 설명서 주소(frontend/public/guide/).
// 화면마다 그 화면을 설명하는 절(#id)로 바로 연다.
// 부스 대표는 부스 모드를 포함해 일반 회원용 설명서를 연다. 부스 운영 설명도 일반 회원용에 있다.
export const GUIDE_STAFF_ROLES = Object.freeze(["admin1", "support", "council", "deposit_checker"]);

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
  // 부스 화면 설명은 부스 대표가 보는 일반 회원용에 있다(근무 부스 축준위도 같은 화면).
  "booth-management.html": { member: "boothmode" },
  "booth.html": { member: "qr" },
  "bingo-officer.html": { staff: "officer" },
};

// 부스 모드에서 열리는 화면(부스 관리·현장 결제, 예약 탭으로 여는 옛 부스 예약 주소)
const shopSections = { "booth-management.html": "boothmode", "booth.html": "qr", "reservations.html": "resv" };

export function guideHref(page, role, { shopMode = false } = {}) {
  // 부스 모드(상점 화면)는 일반 회원용의 '부스 대표라면'을 연다.
  if (shopMode) return `guide/#${shopSections[page] || "booth"}`;
  const entry = sections[page] || {};
  const staff = GUIDE_STAFF_ROLES.includes(role);
  if (staff && entry.staff) return `guide/staff.html#${entry.staff}`;
  if (entry.member) return `guide/#${entry.member}`;
  return staff ? "guide/staff.html" : "guide/";
}

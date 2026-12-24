// 홈과 정적 부스 지도가 파일 경로, 아이콘, 표시 순서를 공유합니다.
const home = ["index.html", "Building2", "홈"];
const contact = ["about.html#contact", "MessageCircle", "문의"];
export function accountLinks(profile, config) {
  if (previousRoles.has(profile?.role)) profile = {...profile, role:previousRoles.get(profile.role)};
  if (profile?.status !== "active" || profile.systemMerchant || (!config.systemOpen && profile.role !== "admin1")) return [home];
  if (["booth_rep", "admin1"].includes(profile.role) && profile.boothSession) {
    return [["index.html", "Building2", "부스 관리"], ["reservations.html", "ClipboardCheck", "부스 예약"], ...(profile.role==="booth_rep"?[contact]:[])];
  }
  if (["member", "teacher", "booth_rep"].includes(profile.role)) {
    return [home, ["reservation/", "Utensils", "학생회 부스"], ["topup.html", "Banknote", "충전"],
      ["history.html", "History", "내역"], contact];
  }
  if (["admin1", "support", "council"].includes(profile.role)) {
    return [home, ["admin.html", "ShieldCheck", "관리"], profile.role === "admin1" ? ["points.html", "Banknote", "충전"] :
      profile.role === "support" ? ["reservation/admin.html", "Utensils", "학생회 운영"] : ["bingo-officer.html", "QrCode", "학생회 QR"],
      ["history.html", "History", "거래"], ["settings.html", "Settings", "설정"]];
  }
  if (profile.role === "deposit_checker") {
    return [home, ["deposit.html", "ClipboardCheck", "입금 확인"], ["settings.html", "Settings", "설정"]];
  }
  return [home];
}

const previousRoles = new Map([['student','member'],['class_rep','booth_rep'],['admin','admin1'],['admin2','support'],['admin3','council'],['field_admin','support']]);
export function shortcutProfile(data, authTime) {
  if (!data || data.withdrawalId) return null;
  return {
    ...data, role:previousRoles.get(data.role) ?? data.role,
    boothSession:Number.isInteger(authTime) && data.boothSession?.authTime === authTime ? data.boothSession : null,
  };
}

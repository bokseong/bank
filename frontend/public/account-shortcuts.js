// 홈과 정적 부스 지도가 파일 경로, 아이콘, 표시 순서를 공유합니다.
const home = ["index.html", "Building2", "홈"];
const contact = ["about.html#contact", "MessageCircle", "문의"];
export function accountLinks(profile, config) {
  if (profile?.status !== "active" || profile.systemMerchant || (!config.systemOpen && profile.role !== "admin1")) return [home];
  if (["booth_rep", "admin1"].includes(profile.role) && profile.boothSession) {
    return [["index.html", "Building2", "부스 관리"], ["reservations.html", "ClipboardCheck", "부스 예약"], ...(profile.role==="booth_rep"?[contact]:[])];
  }
  if (["member", "teacher", "booth_rep"].includes(profile.role)) {
    return [home, ["reservation/", "Utensils", "학생회 부스"], ["topup.html", "Banknote", "충전"],
      ["history.html", "History", "내역"], contact];
  }
  if (["admin1", "admin2", "admin3"].includes(profile.role)) {
    return [home, ["admin.html", "ShieldCheck", "관리"], ["points.html", "Banknote", "충전"],
      ["history.html", "History", "거래"], ["settings.html", "Settings", "내 정보"]];
  }
  if (profile.role === "deposit_checker") {
    return [home, ["deposit.html", "ClipboardCheck", "입금 확인"], ["settings.html", "Settings", "내 정보"]];
  }
  return [home];
}

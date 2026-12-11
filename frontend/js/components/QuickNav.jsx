import { Banknote, Building2, ClipboardCheck, History, QrCode, Settings, ShieldCheck, Utensils } from "lucide-react";
import { autoTopupRoles, base, creditOperatorRoles, isAdmin1, isDepositChecker } from "../app/shared";

const defaultShortcuts = [
    ["index.html", Building2, "홈"],
    ["payment.html", QrCode, "QR 결제"],
    ["topup.html", Banknote, "충전"],
    ["history.html", History, "내역"],
    ["settings.html", Settings, "설정"],
  ];

const home = ["index.html", Building2, "홈"];
export function accountShortcuts(profile, config) {
  if (profile?.status !== "active" || profile.systemMerchant || (!config.systemOpen && !isAdmin1(profile))) return [home];
  if (["booth_rep", "admin1"].includes(profile.role) && profile.boothSession) {
    return [["index.html", Building2, "부스 관리"], ["reservations.html", ClipboardCheck, "부스 예약"]];
  }
  if (autoTopupRoles.includes(profile.role)) {
    return [home, ["reservation/", Utensils, "학생회 부스"], ["topup.html", Banknote, "충전"],
      ["history.html", History, "내역"], ["settings.html", Settings, "설정"]];
  }
  if (creditOperatorRoles.includes(profile.role)) {
    return [home, ["admin.html", ShieldCheck, "관리"], ["points.html", Banknote, "충전"],
      ["history.html", History, "거래"], ["settings.html", Settings, "내 정보"]];
  }
  if (isDepositChecker(profile)) {
    return [home, ["deposit.html", ClipboardCheck, "입금 확인"], ["settings.html", Settings, "내 정보"]];
  }
  return [home];
}

export function QuickNav({ shortcuts = defaultShortcuts }) {
  return <nav className="quick-nav" aria-label="바로가기 메뉴">
    {shortcuts.map(([file, Icon, label]) => <a key={file} href={`${base}${file}`}><Icon />{label}</a>)}
  </nav>;
}

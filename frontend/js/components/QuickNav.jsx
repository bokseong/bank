import { Banknote, Building2, History, QrCode, Settings } from "lucide-react";
import { base } from "../app/shared";

export function QuickNav() {
  const shortcuts = [
    ["index.html", Building2, "홈"],
    ["payment.html", QrCode, "QR 결제"],
    ["topup.html", Banknote, "충전"],
    ["history.html", History, "내역"],
    ["settings.html", Settings, "설정"],
  ];
  return <nav className="quick-nav" aria-label="바로가기 메뉴">
    {shortcuts.map(([file, Icon, label]) => <a key={file} href={`${base}${file}`}><Icon />{label}</a>)}
  </nav>;
}

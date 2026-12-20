import { Banknote, Building2, ClipboardCheck, History, QrCode, MessageCircle, Settings, ShieldCheck, Utensils } from "lucide-react";
import { base } from "../app/shared";
import { accountLinks } from "../../public/account-shortcuts.js";

const defaultShortcuts = [
    ["index.html", Building2, "홈"],
    ["payment.html", QrCode, "QR 결제"],
    ["topup.html", Banknote, "충전"],
    ["history.html", History, "내역"],
    ["settings.html", Settings, "설정"],
  ];

const icons = { QrCode, Banknote, Building2, ClipboardCheck, History, MessageCircle, Settings, ShieldCheck, Utensils };
export function accountShortcuts(profile, config) {
  return accountLinks(profile, config).map(([file, icon, label]) => [file, icons[icon], label]);
}

export function QuickNav({ shortcuts = defaultShortcuts }) {
  return <nav className="quick-nav" aria-label="바로가기 메뉴">
    {shortcuts.map(([file, Icon, label]) => <a key={file} href={`${base}${file}`}><Icon />{label}</a>)}
  </nav>;
}

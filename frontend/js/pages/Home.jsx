import { Banknote, Building2, ClipboardCheck, Download, History, QrCode, ShieldCheck, UserRound, Utensils } from "lucide-react";
import { useState } from "react";
import { base, isAdmin1, isDepositChecker } from "../app/shared";
import { detectInstallEnvironment } from "../install";
import { Scanner } from "../components/Scanner";
import { won } from "../domain";

// 메뉴 타일 색: 진한 배경(흰 아이콘) 또는 연한 배경(soft-*, 색 아이콘)
const tileColors = {
  "festival/": "blue",
  "reservation/": "red",
  "payment.html": "green",
  "topup.html": "soft-yellow",
  "history.html": "purple",
  "settings.html": "soft-blue",
  "admin.html": "soft-blue",
  "deposit.html": "green",
  "points.html": "soft-yellow",
  "booth.html": "green",
  "download.html": "soft-blue",
};

export function HomeDashboard({ profile }) {
  const canPay = profile.role !== "shop" && !isDepositChecker(profile);
  // 카메라는 사용자가 명시적으로 시작 버튼을 누른 뒤에만 권한을 요청한다.
  const [scanning, setScanning] = useState(false);
  const destinations = isAdmin1(profile)
    ? [{ href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 입금 알림과 충전 요청을 확인합니다." }, { href: "history.html", icon: History, title: "결제 페이지", description: "전체 결제 기록을 조회합니다." }, { href: "admin.html", icon: ShieldCheck, title: "관리자 페이지", description: "계정 권한, 가입 승인과 운영 설정을 관리합니다." }, { href: "points.html", icon: Banknote, title: "포인트 충전", description: "모든 등급의 계정에 포인트를 충전합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
    : profile.role === "admin2"
      ? [{ href: "history.html", icon: History, title: "거래 내역", description: "포인트 조절과 결제 기록을 조회합니다." }, { href: "points.html", icon: Banknote, title: "포인트 조절", description: "현금 수납 확인 후 포인트를 충전하고 환불을 검토합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
      : isDepositChecker(profile)
        ? [{ href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 거래내역을 대조하여 보류 충전을 확정합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
      : profile.role === "shop"
        ? [{ href: "booth.html", icon: QrCode, title: "상점 관리", description: "상품·가격을 등록하고 주문 QR을 만듭니다." }, { href: "history.html", icon: History, title: "결제 페이지", description: "상점 거래 기록을 조회합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
        : [
            { href: "payment.html", icon: QrCode, title: "QR 결제", description: "상점의 임시 주문 QR을 스캔합니다." },
            { href: "history.html", icon: History, title: "결제 페이지", description: "내 결제 기록을 조회합니다." },
            { href: "topup.html", icon: Banknote, title: "포인트 충전", description: "고유 입금 금액을 발급받아 본인 계정에 충전합니다." },
            { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." },
          ];
  // QR 결제 타일은 결제 페이지로 가지 않고 이 화면에서 바로 카메라를 연다.
  const tiles = [
    { href: "festival/", icon: Building2, title: "부스 지도" },
    { href: "reservation/", icon: Utensils, title: "먹거리 예약" },
    ...destinations,
    ...(detectInstallEnvironment().hideDownloads ? [] : [{ href: "download.html", icon: Download, title: "앱 다운로드" }]),
  ];
  return (
    <>
      {scanning && <section className="panel home-qr-scanner">
        <Scanner onClose={() => setScanning(false)} onRead={(qr) => { location.href = `${base}payment.html?orderId=${encodeURIComponent(qr.orderId)}&shopId=${encodeURIComponent(qr.shopId)}`; }} />
      </section>}
      <section className="home-head">
        <h1>내 포인트</h1>
        <div className="home-balance">
          <span className="home-balance-icon" aria-hidden="true">P</span>
          <div>
            <span>사용 가능</span>
            <strong>{won(profile.balance)}</strong>
          </div>
        </div>
      </section>
      <section className="home-links" aria-label="주요 메뉴">
        {tiles.map(({ href, icon: Icon, title }) => (
          <a
            className="home-link-tile"
            href={`${base}${href}`}
            key={href}
            onClick={href === "payment.html" && canPay ? (event) => { event.preventDefault(); setScanning(true); window.scrollTo({ top: 0, behavior: "smooth" }); } : undefined}
          >
            <span className={`home-tile-icon tile-${tileColors[href] || "soft"}`}><Icon /></span>
            <strong>{title}</strong>
          </a>
        ))}
      </section>
    </>
  );
}

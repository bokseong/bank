import { Banknote, Building2, Camera, ClipboardCheck, History, QrCode, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { base, isAdmin1, isDepositChecker } from "../app/shared";
import { Scanner } from "../components/Scanner";
import { won } from "../domain";

export function HomeDashboard({ profile, config }) {
  const canPay = profile.role !== "shop" && !isDepositChecker(profile);
  // 카메라는 사용자가 명시적으로 시작 버튼을 누른 뒤에만 권한을 요청한다.
  const [scanning, setScanning] = useState(false);
  const destinations = isAdmin1(profile)
    ? [{ href: "admin.html", icon: ShieldCheck, title: "관리자 페이지", description: "계정 권한, 가입 승인과 운영 설정을 관리합니다." }, { href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 입금 알림과 충전 요청을 확인합니다." }, { href: "points.html", icon: Banknote, title: "포인트 충전", description: "모든 등급의 계정에 포인트를 충전합니다." }, { href: "history.html", icon: History, title: "결제 페이지", description: "전체 결제 기록을 조회합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
    : profile.role === "admin2"
      ? [{ href: "points.html", icon: Banknote, title: "포인트 조절", description: "현금 수납 확인 후 포인트를 충전하고 환불을 검토합니다." }, { href: "history.html", icon: History, title: "거래 내역", description: "포인트 조절과 결제 기록을 조회합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
      : isDepositChecker(profile)
        ? [{ href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 거래내역을 대조하여 보류 충전을 확정합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
      : profile.role === "shop"
        ? [{ href: "booth.html", icon: QrCode, title: "상점 관리", description: "상품·가격을 등록하고 주문 QR을 만듭니다." }, { href: "history.html", icon: History, title: "결제 페이지", description: "상점 거래 기록을 조회합니다." }, { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." }]
        : [
            { href: "payment.html", icon: QrCode, title: "QR 결제", description: "상점의 임시 주문 QR을 스캔합니다." },
            { href: "topup.html", icon: Banknote, title: "포인트 충전", description: "고유 입금 금액을 발급받아 본인 계정에 충전합니다." },
            { href: "history.html", icon: History, title: "결제 페이지", description: "내 결제 기록을 조회합니다." },
            { href: "settings.html", icon: UserRound, title: "내 정보 조회", description: "내 계정 정보를 확인합니다." },
          ];
  return (
    <>
      <section className="home-welcome">
        <span>FESTIVAL BANK</span>
        <h1>내 축제은행</h1>
        <p>결제·충전·거래 내역을 한 곳에서 간편하게 확인하세요.</p>
        <div className="home-welcome-summary">
          <span>사용 가능 잔액</span>
          <strong>{won(profile.balance)}</strong>
          <small>{canPay ? "부스 QR을 스캔해 바로 결제할 수 있어요." : "아래 메뉴에서 필요한 업무를 시작하세요."}</small>
        </div>
        {config.announcement && <p className="home-welcome-notice">알림 · {config.announcement}</p>}
      </section>
      {canPay && <section className="panel home-qr-scanner">
        <div className="home-qr-heading"><div><span>QUICK PAY</span><h2>바로 QR 결제</h2><p>부스의 결제 QR을 카메라로 인식하세요.</p></div>{!scanning && <button onClick={() => setScanning(true)}><Camera /> QR 인식 시작</button>}</div>
        {scanning && <Scanner onClose={() => setScanning(false)} onRead={(qr) => { location.href = `${base}payment.html?orderId=${encodeURIComponent(qr.orderId)}&shopId=${encodeURIComponent(qr.shopId)}`; }} />}
      </section>}
      <section className="home-links" aria-label="주요 메뉴">
        <a className="home-link-card" href={`${base}festival/`}><span className="home-link-icon"><Building2 /></span><strong>축제 부스 지도</strong><p>층별 지도와 목록에서 부스를 찾아보세요.</p><span className="home-link-action">이동하기 →</span></a>
        <a className="home-link-card" href={`${base}reservation/`}><span className="home-link-icon"><ClipboardCheck /></span><strong>먹거리 예약</strong><p>예약 신청과 대기 상태를 확인합니다.</p><span className="home-link-action">이동하기 →</span></a>
        {destinations.map(({ href, icon: Icon, title, description }) => (
          <a className="home-link-card" href={`${base}${href}`} key={href}>
            <span className="home-link-icon"><Icon /></span>
            <strong>{title}</strong>
            <p>{description}</p>
            <span className="home-link-action">이동하기 →</span>
          </a>
        ))}
      </section>
    </>
  );
}

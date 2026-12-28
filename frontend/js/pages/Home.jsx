import { councilStaffRoles } from '../app/shared';
import {httpsCallable} from '../app/deviceCall';
import { functions } from '../firebase';
import { RefreshCw, Banknote, Map, CalendarCheck, Sparkles, ClipboardCheck, ListOrdered, Store, Download, History, QrCode, ShieldCheck, UserRound, Utensils } from "lucide-react";
import { useState, useEffect } from "react";
import { base, paymentRoles, bingoOperatorRoles, isAdmin1, isDepositChecker } from "../app/shared";
import { isBingoToken } from "../app/bingo";
import { lazyPage } from "../app/lazyPage";
import { Suspense } from "react";
import { parseOrderQr } from "../qr";
import { parseDonationQr, donationUrl } from "../app/donationQr";
import { detectInstallEnvironment } from "../install";
import { savedPosterCount, usePosters } from "../app/posters";
import { PosterCarousel } from "../components/PosterCarousel";
import { Scanner } from "../components/Scanner";
import { won } from "../domain";

const BingoCard = lazyPage(() => import("./Bingo"), "BingoCard");

function HomePosters() {
  const posters=usePosters();
  // 포스터가 늦게 떠도 아래 포인트·메뉴가 밀리지 않게, 지난번에 포스터가 있었으면 자리를 비워 둔다.
  if(!posters) {
    const count=savedPosterCount();
    return count ? <div className="poster-carousel" aria-hidden="true">
      <div className="poster-track"><div className="poster-slide"/></div>
      {count>1 && <div className="poster-dots"/>}
    </div> : null;
  }
  return posters.length ? <PosterCarousel key={posters.map(p=>p.id || p.image).join(",")} posters={posters}/> : null;
}

// 메뉴 타일 색: 진한 배경(흰 아이콘) 또는 연한 배경(soft-*, 색 아이콘)
const tileColors = {
  "reservations.html": "soft-blue",
  "festival/": "blue",
  "festival/?view=list": "soft-blue",
  "reservation/": "red",
  "topup.html": "green",
  "history.html": "purple",
  "settings.html": "soft-blue",
  "admin.html": "soft-blue",
  "deposit.html": "green",
  "points.html": "soft-yellow",
  "booth.html": "green",
  "download.html": "soft-blue",
  "bingo-officer.html": "yellow",
};

// 홈 QR 버튼은 결제 QR과 학생회 빙고 QR을 모두 읽는다.
const parseHomeQr = (text) => parseDonationQr(text) || (isBingoToken(text) ? { bingo: String(text).trim() } : parseOrderQr(text));

function BalanceRefresh({ refreshBalance }) {
  const [state, setState] = useState("");
  useEffect(() => {
    if (!state || state === "busy") return;
    const timer = setTimeout(() => setState(""), 3000);
    return () => clearTimeout(timer);
  }, [state]);
  async function refresh() {
    if (state === "busy") return;
    setState("busy");
    try { setState(await refreshBalance() ? "done" : "error"); }
    catch { setState("error"); }
  }
  const label = {busy:"확인 중…",done:"확인 완료",error:"다시 시도"}[state] || "잔액 새로고침";
  return <button type="button" className="plain home-refresh" onClick={refresh} disabled={state === "busy"}
    aria-label="잔액 새로고침" aria-busy={state === "busy"}>
    <RefreshCw size={16} aria-hidden="true" /><span aria-live="polite">{label}</span>
  </button>;
}

export function HomeDashboard({ profile, config = {}, live = true, refreshBalance }) {
  const [assignedUid, setAssignedUid] = useState(null);
  useEffect(() => {
    let current = true;
    if (profile.role === 'booth_rep') {
      httpsCallable(functions,'festivalDesk')({action:'choices'}).then(({data}) => {
        if (current) setAssignedUid(data.booths.length ? profile.id : null);
      }).catch(() => { if (current) setAssignedUid(null); });
    }
    return () => { current = false; };
  }, [profile.id, profile.role]);
  const canPay = paymentRoles.includes(profile.role);
  // 카메라는 사용자가 명시적으로 시작 버튼을 누른 뒤에만 권한을 요청한다.
  const [scanning, setScanning] = useState(false);
  const destinations = isAdmin1(profile)
    ? [{ href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 입금 알림과 충전 요청을 확인합니다.", staff: true }, { href: "history.html", icon: History, title: "거래 내역", description: "전체 결제 기록을 조회합니다." }, { href: "admin.html", icon: ShieldCheck, title: "관리자 페이지", description: "계정 권한, 가입 승인과 운영 설정을 관리합니다.", staff: true }, { href: "points.html", icon: Banknote, title: "회원 포인트 충전", description: "대상 계정을 선택해 포인트를 충전합니다.", staff: true }, { href: "settings.html", icon: UserRound, title: "설정", description: "내 계정 정보를 확인합니다." }]
    : isDepositChecker(profile)
        ? [{ href: "deposit.html", icon: ClipboardCheck, title: "입금 확인", description: "은행 거래내역을 대조하여 보류 충전을 확정합니다.", staff: true }, { href: "settings.html", icon: UserRound, title: "설정", description: "내 계정 정보를 확인합니다." }]
        : [
            { href: "history.html", icon: History, title: "거래 내역", description: "본인이 참여한 거래를 조회합니다." },
            { href: "topup.html", icon: Banknote, title: "포인트 충전", description: "고유 입금 금액을 발급받아 본인 계정에 충전합니다." },
            { href: "settings.html", icon: UserRound, title: "설정", description: "내 계정 정보를 확인합니다." },
          ];
  const tiles = [
    ...(isAdmin1(profile) ? [{ href: "booth.html", icon: QrCode, title: "현장 결제 QR 발급", staff: true }] : []),
    ...(isAdmin1(profile) || (profile.role === 'booth_rep' && assignedUid === profile.id) || councilStaffRoles.includes(profile.role)
      ? [{href:"booth-management.html", icon:Store, title:"부스 관리", staff: true}] : []),
    ...(bingoOperatorRoles.includes(profile.role) ? [{ href: "bingo-officer.html", icon: Sparkles, title: "내 학생회 QR", staff: true }] : []),
    { href: "festival/", icon: Map, title: "부스 지도" },
    { href: "donation/", icon: Map, title: "기부 부스 위치" },
    { href: "festival/?view=list", icon: CalendarCheck, title: "예약하기" },
    ...(!["deposit_checker","shop"].includes(profile.role) ? [{ href: "reservation/", icon: Utensils, title: "학생회 먹거리 부스 예약" }] : []),
    ...(canPay ? [{ href: "reservations.html", icon: ListOrdered, title: "내 대기 현황" }] : []),
    ...destinations,
    ...(detectInstallEnvironment().hideDownloads ? [] : [{ href: "download.html", icon: Download, title: "앱 다운로드" }]),
  ];
  // 색이 진한 타일을 앞줄에, 연한 타일을 뒷줄에 모아 줄마다 색감이 섞이지 않게 한다(같은 묶음 안에서는 원래 순서 유지).
  const isSoftTile = (href) => (tileColors[href] || "soft").startsWith("soft");
  tiles.sort((a, b) => isSoftTile(a.href) - isSoftTile(b.href));
  // 운영(관리자·담당자) 전용 메뉴는 일반 메뉴와 섞이지 않게 따로 묶어 보여 준다.
  const staffTiles = tiles.filter((tile) => tile.staff), memberTiles = tiles.filter((tile) => !tile.staff);
  const renderTile = ({ href, icon: Icon, title }) => (
    <a className="home-link-tile" href={`${base}${href}`} key={href}>
      <span className={`home-tile-icon tile-${tileColors[href] || "soft"}`}><Icon aria-hidden="true" /></span>
      <strong>{title}</strong>
    </a>
  );
  return (
    <>
      <HomePosters />
      <section className="home-head">
        <h1>내 포인트</h1>
        <div className="home-balance">
          <span className="home-balance-icon" aria-hidden="true">P</span>
          <div>
            <span>사용 가능</span>
            <strong aria-live="polite">{won(profile.balance)}</strong>
          </div>
          {refreshBalance && <BalanceRefresh key={profile.id} refreshBalance={refreshBalance} />}
        </div>
        {!live && <small role="status">실시간 연결 중입니다. 충전 직후에는 잔액을 새로고침해 주세요.</small>}
      </section>
      {canPay && config.bingoEnabled !== false && <Suspense fallback={null}><BingoCard uid={profile.id} /></Suspense>}
      {staffTiles.length > 0 && (
        <section className="home-staff" aria-labelledby="home-staff-title">
          <h2 id="home-staff-title"><ShieldCheck aria-hidden="true" />운영 메뉴<small>권한이 있는 계정에만 보여요</small></h2>
          <div className="home-links">{staffTiles.map(renderTile)}</div>
        </section>
      )}
      <section className="home-links" aria-label="주요 메뉴">{memberTiles.map(renderTile)}</section>
      {canPay && !scanning && (
        <a
          className="qr-shortcut"
          href={`${base}payment.html`}
          aria-label="QR 결제"
          title="QR 결제"
          onClick={(event) => { event.preventDefault(); setScanning(true); }}
        >
          <QrCode aria-hidden="true" />
          <span>QR 결제</span>
        </a>
      )}
      {scanning && (
        <div className="qr-modal" role="dialog" aria-modal="true" aria-label="결제 QR 스캔" onClick={(event) => event.target === event.currentTarget && setScanning(false)}>
          <Scanner title="QR 찍기" parse={parseHomeQr} onClose={() => setScanning(false)} onRead={(qr) => {
            if (qr.token) { location.assign(donationUrl(qr.boothId,qr.token)); return; }
            location.href = qr.bingo
              ? `${base}bingo.html?claim=${encodeURIComponent(qr.bingo)}`
              : `${base}payment.html?orderId=${encodeURIComponent(qr.orderId)}&shopId=${encodeURIComponent(qr.shopId)}`;
          }} />
        </div>
      )}
    </>
  );
}

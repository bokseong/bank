import { councilStaffRoles } from '../app/shared';
import { IncidentNotice } from "../components/IncidentNotice";
import { AppCheckNotice } from "../components/AppCheckNotice";
import {PaymentRecovery} from '../components/PaymentRecovery';
import { useActionProgress } from "./useActionProgress";
import { signOut } from "firebase/auth";
import { CircleHelp, LogOut, ShieldCheck } from "lucide-react";
import React, { useEffect } from "react";
import { lazyPage } from "./lazyPage";
import { AccessDenied } from "../components/AccessDenied";
import { TopBar } from "../components/TopBar";
import { auth } from "../firebase";
import SiteFooter from "../footer";
import { detectInstallEnvironment } from "../install";
import SchoolLogo from "../logo";
import { navigateBackFromAdmin } from "./adminNavigation";
import { Auth } from "../pages/Auth";

import { applyTextScale, autoTopupRoles, paymentRoles, donationOperatorRoles, adminRoles, bingoOperatorRoles, creditOperatorRoles, displayRole, roles, base, isAdmin1, isDepositChecker, readTextScale } from "./shared";
import { accountShortcuts } from "../components/QuickNav";
import { useSession } from "./useSession";
import { guideHref } from "./guide";

const loadHome = () => import("../pages/Home");
const loadInbox = () => import("../components/Inbox");
const HomeDashboard = lazyPage(loadHome, "HomeDashboard");
const LazyInbox = lazyPage(loadInbox, "Inbox");

function preloadMemberScreen() {
  void loadInbox().catch(() => {});
  if (location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) {
    void loadHome().catch(() => {});
  }
}

function Inbox(props) {
  return <React.Suspense fallback={null}><LazyInbox {...props} /></React.Suspense>;
}

// Only fetch these screens once the session and access checks allow them.
const AccountWaitNotifications = lazyPage(() => import("../components/WaitAlerts"), "AccountWaitNotifications");
const ReservationLookup = lazyPage(() => import("../pages/ReservationLookup"), "ReservationLookup");
const BoothManager = lazyPage(() => import("../pages/BoothManager"), "BoothManager");
const Bingo = lazyPage(() => import("../pages/Bingo"), "Bingo");
const BingoOfficer = lazyPage(() => import("../pages/BingoOfficer"), "BingoOfficer");
const DonationDesk = lazyPage(() => import("../pages/DonationDesk"), "DonationDesk");
const HistoryList = lazyPage(() => import("../components/HistoryList"), "HistoryList");
const PaymentAuditList = lazyPage(() => import("../components/HistoryList"), "PaymentAuditList");
const Contact = lazyPage(() => import("../pages/Contact"), "Contact");
const About = lazyPage(() => import("../pages/About"), "About");
const DownloadPage = lazyPage(() => import("../pages/Download"), "DownloadPage");
const Signup = lazyPage(() => import("../pages/Signup"), "Signup");
const VerifyEmail = lazyPage(() => import("../pages/VerifyEmail"), "VerifyEmail");
const Admin = lazyPage(() => import("../pages/Admin"), "Admin");
const PointControl = lazyPage(() => import("../pages/PointControl"), "PointControl");
const DepositReview = lazyPage(() => import("../pages/DepositReview"), "DepositReview");
const UserSettings = lazyPage(() => import("../pages/Settings"), "UserSettings");
const AutoTopUp = lazyPage(() => import("../pages/TopUp"), "AutoTopUp");
const Pay = lazyPage(() => import("../pages/Pay"), "Pay");

export function App() {
  useEffect(() => {
    document.documentElement.classList.remove("dark-theme");
    localStorage.removeItem("bokseong-festival-bank-theme");
    applyTextScale(readTextScale());
  }, []);
  return <AuthenticatedApp />;
}

// 하위 화면 상단 막대에 쓰는 화면 이름.
const pageTitles = {
  "wallet.html": "내 지갑",
  "payment.html": "QR 결제",
  "history.html": "거래 내역",
  "settings.html": "설정",
  "admin.html": "관리",
  "points.html": "포인트 충전",
  "topup.html": "포인트 충전",
  "deposit.html": "입금 확인",
  "reservations.html": "내 대기 현황",
  "booth-management.html": "부스 관리",
  "booth.html": "부스 관리",
  "bingo.html": "학생회를 찾아라",
  "bingo-officer.html": "내 학생회 QR",
  "donation-qr.html": "기부 QR",
};

// 로그인 전·불러오는 중 화면에도 하위 페이지라면 뒤로가기 막대를 둔다.
function WithTopBar({ page, children }) {
  if (page === "index.html") return children;
  return <><TopBar title={pageTitles[page] || "복성페이"} />{children}</>;
}

export function AuthenticatedApp() {
  const [withdrawalBusy, setWithdrawalBusy] = React.useState(false);
  const { loading, user, pendingEmail, profile, config, error, live, refreshBalance } = useSession({withdrawalBusy, onVerified:preloadMemberScreen});
  const page = location.pathname.split("/").pop() || "index.html";
  useActionProgress(loading, page === "index.html" ? "홈을 불러오고 있어요" : "화면을 불러오고 있어요");
  useEffect(() => {
    if (!loading && user && profile && page === "index.html") {
      window.requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
    }
  }, [loading, page, profile?.id, user?.uid]);
  if (loading) return <WithTopBar page={page}><div className="loading">불러오는 중…</div></WithTopBar>;
  if (error)
    return (
      <WithTopBar page={page}><main className="loading">
        <p>서비스 연결을 완료하지 못했습니다.</p>
        <p className="error">{error}</p>
        <p className="hint">관리자는 Firebase App Check의 웹 앱 등록과 reCAPTCHA 허용 도메인(bokseong.github.io)을 확인해 주세요.</p>
        <button onClick={() => location.reload()}>다시 시도</button>
        {user && <button onClick={() => signOut(auth)}>로그아웃</button>}
      </main></WithTopBar>
    );
  if (!user && page === "about.html") return <About />;
  if (pendingEmail) return <WithTopBar page={page}><VerifyEmail key={pendingEmail.uid} user={pendingEmail} /></WithTopBar>;
  if (!user) return <WithTopBar page={page}><Auth /></WithTopBar>;
  if (page === "signup.html" && !profile) return <Signup key={user.uid} uid={user.uid} />;
  if (!profile)
    return (
      <WithTopBar page={page}><div className="loading">
        계정 정보를 생성하는 중입니다.
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </div></WithTopBar>
    );
  if (profile.systemMerchant || ['shop','settlement'].includes(profile.role)) return <WithTopBar page={page}><main className="pending"><p>부스 대표 계정으로 로그인한 뒤 상점 모드로 전환하세요.</p><button onClick={()=>signOut(auth)}>로그아웃</button></main></WithTopBar>;
  if (!Object.hasOwn(roles, profile.role)) return <WithTopBar page={page}><AccessDenied /></WithTopBar>;
  if (profile.status !== "active")
    return (
      <WithTopBar page={page}><main className="pending">
        <ShieldCheck />
        <h1>사용할 수 없는 계정입니다</h1>
        <p>계정 상태를 확인하려면 운영자에게 문의해 주세요.</p>
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </main></WithTopBar>
    );
  if (page === "about.html") return <About profile={profile} config={config} />;
  if (page === "contact.html") return <Contact profile={profile} config={config} />;
  if (page === "download.html") return <DownloadPage profile={profile} config={config} />;
  if (!config.systemOpen && !isAdmin1(profile))
    return (
      <WithTopBar page={page}><main className="pending">
        <ShieldCheck />
        <h1>현재 복성페이 운영 시간이 아닙니다</h1>
        <p>{config.announcement}</p>
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </main></WithTopBar>
    );
  // 부스 대표와 관리자는 부스 모드로 들어가면 부스 관리 화면만 쓴다.
  const shopMode = ["booth_rep", "admin1"].includes(profile.role) && !!profile.boothSession;
  let content;
  if (shopMode && !["booth-management.html", "booth.html", "donation-qr.html"].includes(page)) {
    // 예전 '부스 예약' 주소(reservations.html)는 부스 관리의 예약 탭으로 연다.
    content = ["index.html", "reservations.html"].includes(page)
      ? <BoothManager key={profile.boothSession.boothId} profile={profile} />
      : <AccessDenied />;
  } else if (page === "index.html") content = <HomeDashboard profile={profile} config={config} live={live} refreshBalance={refreshBalance} />;
  // 부스 관리: 관리자(모든 부스), 부스 관리자(배정된 부스), 현장 관리자(근무 부스의 판매·예약만).
  else if (["booth-management.html","booth.html"].includes(page)) content = ['admin1','booth_rep'].includes(profile.role) || councilStaffRoles.includes(profile.role)
    ? <BoothManager key={JSON.stringify([profile.id,profile.role,profile.boothSession?.boothId,profile.workBooth])} profile={profile} /> : <AccessDenied />;
  else if (page === "bingo.html") content = paymentRoles.includes(profile.role) && config.bingoEnabled !== false ? <Bingo profile={profile} /> : <AccessDenied />;
  else if (page === "bingo-officer.html") content = bingoOperatorRoles.includes(profile.role) ? <BingoOfficer config={config} /> : <AccessDenied />;
  else if (page === "donation-qr.html") content = donationOperatorRoles.includes(profile.role)
    ? <DonationDesk key={profile.id} profile={profile} /> : <AccessDenied />;
  else if (page === "reservations.html") content = paymentRoles.includes(profile.role)
    ? <ReservationLookup key={JSON.stringify([profile.id, profile.role, profile.workBooth])} profile={profile} /> : <AccessDenied />;
  else if (page === "history.html")
    content = <React.Fragment key={profile.id + profile.role}><HistoryList uid={profile.id} admin={isAdmin1(profile)} canPay={paymentRoles.includes(profile.role)} canCancel={paymentRoles.includes(profile.role)} />{isAdmin1(profile) && <PaymentAuditList />}</React.Fragment>;
  else if (page === "settings.html") content = <UserSettings key={user.uid} profile={profile} onWithdrawalBusy={setWithdrawalBusy} />;
  else if (page === "admin.html") content = adminRoles.includes(profile.role) ? <Admin key={profile.id + profile.role} config={config} profile={profile} /> : <AccessDenied />;
  else if (page === "points.html") content = creditOperatorRoles.includes(profile.role) ? <PointControl key={profile.id + profile.role} profile={profile} config={config} /> : <AccessDenied />;
  else if (page === "topup.html") content = autoTopupRoles.includes(profile.role) ? <AutoTopUp refreshBalance={refreshBalance} key={profile.id} profile={profile} config={config} /> : <AccessDenied />;
  else if (page === "deposit.html") content = isDepositChecker(profile) || isAdmin1(profile) ? <DepositReview key={profile.id + profile.role} fullAccess={isAdmin1(profile)} /> : <AccessDenied />;
  else if (page === "payment.html" && paymentRoles.includes(profile.role))
    content = <Pay refreshBalance={refreshBalance} profile={profile} config={config} />;
  else content = <AccessDenied />;
  const tabs = accountShortcuts(profile, config);
  const helpHref = `${base}${guideHref(page, profile.role, { shopMode })}`;
  return (
    <div className={`shell${page === "index.html" ? " home-shell" : ""}`}>
      {page === "index.html" ? (
        <header>
          <a
            className="brand"
            href={`${base}index.html`}
          >
            <SchoolLogo />
            {config.festivalName}
          </a>
          <div>
            <span className="header-user">{profile.name || "사용자"}님{displayRole(profile) === "teacher" && " · 교사"}</span>
            <HelpLink href={helpHref} />
            <Inbox key={user.uid} uid={user.uid} announcement={config.announcement} />
            <button className="logout" onClick={() => signOut(auth)}>
              <LogOut />
              로그아웃
            </button>
          </div>
        </header>
      ) : <TopBar
        side={<><HelpLink href={helpHref} /><Inbox key={user.uid} uid={user.uid} announcement={config.announcement} /></>}
        title={shopMode && page === "reservations.html" ? "부스 관리" : pageTitles[page] || config.festivalName}
        onBack={page === "admin.html" && (isAdmin1(profile) || councilStaffRoles.includes(profile.role)) ? navigateBackFromAdmin : undefined}
      />}
      {config.festivalEnded && <div role="status" className="announcement">축제가 종료되어 신규 충전·예약·결제가 중지됐습니다.</div>}
      {config.announcement && (
        <div className="announcement">
          <strong className="announcement-label">공지</strong>
          <span>{config.announcement}</span>
        </div>
      )}
      {tabs.length > 0 && (
        <nav>
          {tabs.map(([file, Icon, label]) => (
            <a
              key={file}
              className={
                page === file
                  ? "active"
                  : ""
              }
              href={`${base}${file}`}
            >
              <Icon />
              {label}
            </a>
          ))}
        </nav>
      )}
      <main className="content">
        {!shopMode && paymentRoles.includes(profile.role) && <PaymentRecovery uid={user.uid} key={user.uid} />}
        {!shopMode && paymentRoles.includes(profile.role) && ["index.html","settings.html"].includes(page) &&
          <React.Suspense fallback={null}>
            <AccountWaitNotifications key={user.uid} uid={user.uid} settingsPage={page === "settings.html"} />
          </React.Suspense>}
        <React.Suspense fallback={<div role="status" className="loading">불러오는 중…</div>}>
          {content}
        </React.Suspense>
      </main>
    </div>
  );
}

// 상단 도움말 버튼: 지금 화면을 설명하는 사용 설명서 위치로 연다.
function HelpLink({ href }) {
  return (
    <a className="header-help" href={href} aria-label="도움말 · 이 화면 사용 설명서">
      <CircleHelp size={18} aria-hidden="true" />
      <small aria-hidden="true">도움말</small>
    </a>
  );
}

export function Root() {
  const environment = detectInstallEnvironment();

  useEffect(() => {
    if (!("serviceWorker" in navigator) || environment.nativeApp) return;
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((error) => {
      console.warn("PWA Service Worker를 등록하지 못했습니다.", error);
    });
  }, [environment.nativeApp]);

  return (
    <>
      <React.Suspense fallback={<div role="status" className="loading">불러오는 중…</div>}><App /></React.Suspense>
      <AppCheckNotice />
      <IncidentNotice />
      <SiteFooter />
    </>
  );
}

import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  GithubAuthProvider,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getCountFromServer,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import {
  ArrowLeft,
  Banknote,
  Building2,
  Camera,
  ClipboardCheck,
  Download,
  Github,
  History,
  LogOut,
  QrCode,
  RefreshCw,
  Settings,
  ShieldCheck,
  UserRound,
  WalletCards,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { auth, db, functions, getRtdb } from "./firebase";
import { friendlyError, validAmount, won } from "./domain";
import SiteFooter from "./footer";
import SchoolLogo from "./logo";
import { detectInstallEnvironment } from "./install";
import { makeOrderQr, parseOrderQr } from "./qr";
import "../css/style.css";

const roles = {
    member: "일반회원",
    shop: "상점",
    admin1: "1급 관리자",
    admin2: "2급 관리자",
    deposit_checker: "입금 확인 담당자",
  },
  types = { payment: "결제", reservation_payment: "예약 결제", external_payment: "외부 사이트 결제", topup: "충전", refund: "환불", cancellation: "결제 취소", adjustment: "포인트 조절" },
  legacyRoles = { student: "member", booth: "shop", admin: "admin1" };
const base = import.meta.env.BASE_URL;
const googleProvider = new GoogleAuthProvider(),
  githubProvider = new GithubAuthProvider();
const ROOT_ADMIN_EMAIL = "github.jwastro09@gmail.com";
const AUTO_TOPUP_PACKAGES = [1000, 5000, 10000, 15000, 20000];
const TEXT_SCALE_KEY = "bokseong-festival-bank-text-scale";
const TEXT_SCALES = [
  ["0.9", "작게"],
  ["1", "기본"],
  ["1.1", "크게"],
  ["1.2", "아주 크게"],
];
function readTextScale() {
  const value = localStorage.getItem(TEXT_SCALE_KEY);
  return TEXT_SCALES.some(([scale]) => scale === value) ? value : "1";
}
function applyTextScale(value) {
  const scale = TEXT_SCALES.some(([candidate]) => candidate === value) ? value : "1";
  document.documentElement.style.setProperty("--app-font-scale", scale);
  localStorage.setItem(TEXT_SCALE_KEY, scale);
  return scale;
}
const isRootAdmin = (user) =>
  user?.emailVerified && user.email?.toLowerCase() === ROOT_ADMIN_EMAIL;
const normalizeRole = (role) => legacyRoles[role] || role || "member";
const isAdmin1 = (profile) => profile?.role === "admin1";
const isAdmin2 = (profile) => profile?.role === "admin2" || isAdmin1(profile);
const isDepositChecker = (profile) => profile?.role === "deposit_checker";
const defaultConfig = {
  festivalName: "복성고 축제은행",
  announcement: "",
  systemOpen: true,
  paymentsEnabled: true,
  topupEnabled: true,
  refundEnabled: true,
  forcePaymentPassword: false,
  minPayment: 1,
  maxPayment: 1000000,
  maxTopupAmount: 50000,
  autoTopupEnabled: false,
  bankAccountLabel: "학생회 운영 계좌",
  bankAccountNumber: "",
  qrExpirySeconds: 180,
  topupOrderExpirySeconds: 60,
};
function navigateBackWithAnimation(fallback = `${base}index.html`) {
  const root = document.documentElement;
  if (root.dataset.backNavigationPending === "true") return;
  const navigate = () => {
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.location.assign(fallback);
  };
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    navigate();
    return;
  }
  root.dataset.backNavigationPending = "true";
  root.classList.add("page-leaving");
  window.setTimeout(navigate, 180);
}
async function writeOperationalLog(event, detail = "") {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  try {
    // Realtime Database SDK는 로그를 쓸 때만 불러와 첫 화면 번들에서 제외한다.
    const [{ push, ref, serverTimestamp }, rtdb] = await Promise.all([import("firebase/database"), getRtdb()]);
    await push(ref(rtdb, `operationalLogs/${uid}`), { event: String(event).slice(0, 40), detail: String(detail).slice(0, 160), at: serverTimestamp() });
  } catch { /* 로그 실패는 결제 흐름을 중단하지 않습니다. */ }
}
function requestProfileDetails(initialName = "", showIntro = true) {
  if (showIntro) alert("처음 로그인한 계정입니다. 이름과 학번을 입력해 계정 정보를 생성해 주세요.");
  let savedName = initialName;
  while (true) {
    if (!savedName) {
      const name = window.prompt("이름을 입력하세요.");
      if (name === null) return null;
      savedName = name.trim();
    }
    const studentId = window.prompt("학번을 숫자로 입력하세요.");
    if (studentId === null) return null;
    const cleanStudentId = studentId.replace(/\D/g, "");
    if (savedName && savedName.length <= 20 && cleanStudentId && cleanStudentId.length <= 10)
      return { name: savedName, studentId: cleanStudentId };
    alert("이름(1~20자)과 학번(숫자 1~10자리)을 확인해 주세요.");
    savedName = "";
  }
}
function useSession() {
  const [s, setS] = useState({
    loading: true,
    user: null,
    profile: null,
    config: defaultConfig,
    error: "",
  });
  const provisioningRef = useRef(false);
  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        try {
          if (!user)
            return setS((x) => ({
              ...x,
              loading: false,
              user: null,
              profile: null,
              error: "",
            }));
          const ref = doc(db, "users", user.uid);
          const configRef = doc(db, "settings", "config");
          // 로그인 직후 로컬 Firestore 캐시가 이전 이름·운영 설정을 먼저 돌려주는
          // 경우가 있다. 첫 화면은 서버에서 확인된 값으로만 구성해 표시 깜빡임을 막는다.
          let p = await getDocFromServer(ref);
          if (!p.exists() && isRootAdmin(user)) {
            await setDoc(ref, {
              name: user.displayName || "최상위 관리자",
              studentId: "ADMIN",
              role: "admin1",
              status: "active",
              balance: 0,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            p = await getDocFromServer(ref);
          }
          if (!p.exists() && !isRootAdmin(user)) {
            if (provisioningRef.current) return;
            provisioningRef.current = true;
            let details = null;
            try {
              if (!window.confirm("이용약관과 개인정보 수집·이용 안내를 확인하고 동의하시겠습니까? 동의하지 않으면 계정을 만들 수 없습니다.\n\n자세한 내용: about.html")) {
                alert("이용약관과 개인정보 수집·이용에 동의하지 않아 로그아웃되었습니다.");
                await signOut(auth);
                return;
              }
              while (true) {
                details = requestProfileDetails(details?.name || "", !details);
                if (!details) {
                  alert("이름과 학번을 입력하지 않아 로그아웃되었습니다.");
                  await signOut(auth);
                  return;
                }
                try {
                  await httpsCallable(functions, "provisionUserProfile")({ name: details.name, studentId: details.studentId, termsAccepted: true, privacyAccepted: true });
                  break;
                } catch (provisionError) {
                  if (String(provisionError?.code || "").endsWith("already-exists")) {
                    alert("이미 사용 중인 학번입니다. 학번을 다시 입력해 주세요.");
                    continue;
                  }
                  throw provisionError;
                }
              }
            } finally {
              provisioningRef.current = false;
            }
            p = await getDocFromServer(ref);
            // 신규 계정은 로그인 화면·딥링크에 남지 않도록 홈으로 한 번만 이동한다.
            window.location.replace(`${base}index.html`);
            return;
          }
          const configSnapshot = await getDocFromServer(configRef);
          setS((x) => ({
            ...x,
            loading: false,
            user,
            error: "",
            config: configSnapshot.exists()
              ? { ...defaultConfig, ...configSnapshot.data() }
              : defaultConfig,
            profile: p.exists()
              ? {
                  id: p.id,
                  ...p.data(),
                  role: isRootAdmin(user) ? "admin1" : normalizeRole(p.data().role),
                }
              : null,
          }));
        } catch (error) {
          console.error("세션 초기화 실패", error);
          setS((x) => ({
            ...x,
            loading: false,
            user,
            profile: null,
            error: friendlyError(error),
          }));
        }
      }),
    [],
  );
  useEffect(() => {
    if (!s.user) return;
    const a = onSnapshot(
      doc(db, "users", s.user.uid),
      (p) =>
        p.exists() && !p.metadata.fromCache &&
        setS((x) => ({
          ...x,
          profile: {
            id: p.id,
            ...p.data(),
            role: isRootAdmin(s.user) ? "admin1" : normalizeRole(p.data().role),
          },
        })),
    );
    const b = onSnapshot(doc(db, "settings", "config"), (c) => {
      // 초기 캐시 스냅샷이 서버에서 읽은 설정을 이전 값으로 덮어쓰지 않게 한다.
      if (c.metadata.fromCache) return;
      setS((x) => ({
        ...x,
        config: c.exists() ? { ...defaultConfig, ...c.data() } : defaultConfig,
      }));
    });
    return () => {
      a();
      b();
    };
  }, [s.user]);
  return s;
}
function ProviderButtons({ busy, onProvider, mode }) {
  return (
    <>
      <div className="divider">
        <span>또는</span>
      </div>
      <div className="provider-buttons">
        <button
          type="button"
          className="provider google"
          disabled={busy}
          onClick={() => onProvider(googleProvider)}
        >
          <b>G</b>Google로 {mode}
        </button>
        <button
          type="button"
          className="provider github"
          disabled={busy}
          onClick={() => onProvider(githubProvider)}
        >
          <Github aria-hidden="true" size={19} strokeWidth={2.2} />GitHub로 {mode}
        </button>
      </div>
    </>
  );
}
function Auth() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (e) {
      // 하나의 화면에서 기존 계정 로그인과 신규 계정 생성을 처리합니다.
      // 계정이 없을 때만 생성하며, 생성 직후 useSession이 이름·학번을 요청합니다.
      // 이메일 열거 방지가 켜진 Firebase 프로젝트는 신규 이메일도
      // auth/invalid-credential로 응답할 수 있으므로 두 경우를 함께 처리합니다.
      if (["auth/user-not-found", "auth/invalid-credential"].includes(e.code)) {
        try {
          await createUserWithEmailAndPassword(auth, email, password);
        } catch (createError) {
          setError(friendlyError(createError));
        }
      } else {
        setError(friendlyError(e));
      }
    } finally {
      setBusy(false);
    }
  }
  async function oauth(provider) {
    setBusy(true);
    setError("");
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function requestPasswordReset() {
    const resetEmail = window.prompt("비밀번호 재설정 메일을 받을 이메일 주소를 입력하세요.", email)?.trim();
    if (!resetEmail) return;
    setBusy(true);
    setError("");
    try {
      await sendPasswordResetEmail(auth, resetEmail);
      setEmail(resetEmail);
      alert("비밀번호 재설정 메일을 보냈습니다. 받은편지함과 스팸함을 확인해 주세요.");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <section className="hero">
        <div className="mark">
          <SchoolLogo />
          복성고 축제은행
        </div>
        <h1>
          결제 시스템
        </h1>
        <p>안전하고 빠르게 결제하세요!</p>
        <div className="hero-points">
          <span>
            <ShieldCheck />
            거래 기록 보호
          </span>
          <span>
            <WalletCards />
            실시간 잔액 확인
          </span>
        </div>
      </section>
      <section className="auth-card">
        <h2>로그인 · 회원가입</h2>
        <p>로그인 시 회원 가입이 자동으로 진행됩니다.</p>
        <form onSubmit={submit}>
          <label>
            이메일
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            비밀번호
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <div className="error">{error}</div>}
          <button disabled={busy}>
            {busy ? "확인 중…" : "이메일로 로그인 · 회원가입"}
          </button>
        </form>
        <button type="button" className="auth-link password-reset" disabled={busy} onClick={requestPasswordReset}>
          비밀번호 찾기 및 재설정
        </button>
        <ProviderButtons busy={busy} onProvider={oauth} mode="로그인" />
        <small className="auth-help">
          최초 계정 생성 전에 이용약관과 개인정보 수집·이용 동의를 확인합니다. 내용은 <a href="https://bokseong.github.io/bank/about.html">여기서</a> 확인할 수 있습니다.
        </small>
        <InstallLink />
      </section>
    </main>
  );
}
// 로그인 화면에서는 떠 있는 다운로드 버튼이 로그인 버튼을 가리므로, 카드 안에 글자 링크로 보여 준다.
function InstallLink() {
  if (detectInstallEnvironment().hideDownloads) return null;
  return (
    <a className="auth-install" href={`${base}download.html`}>
      <Download /> 앱으로 설치하기
    </a>
  );
}
function LegalModal({ type, onClose }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    const template = document.getElementById(`${type}-content`);
    setHtml(template?.innerHTML || "<p>본문을 입력해 주세요.</p>");
  }, [type]);
  return (
    <div className="legal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="legal-modal"
        role="dialog"
        aria-modal="true"
        aria-label={type === "terms" ? "이용약관" : "개인정보 수집 안내"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="legal-body" dangerouslySetInnerHTML={{ __html: html }} />
        <button type="button" onClick={onClose}>
          확인
        </button>
      </section>
    </div>
  );
}
function DownloadShortcut() {
  const page = location.pathname.split("/").pop() || "index.html";
  if (page === "download.html" || detectInstallEnvironment().hideDownloads) return null;
  const goToDownload = (event) => {
    event.preventDefault();
    window.location.assign(`${base}download.html`);
  };
  return (
    <a className="download-shortcut" href={`${base}download.html`} onClick={goToDownload} aria-label="앱 다운로드" title="앱 다운로드">
      <Download />
    </a>
  );
}
function QuickNav() {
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
function DownloadPage() {
  const environment = detectInstallEnvironment();
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installMessage, setInstallMessage] = useState("");
  useEffect(() => {
    const capturePrompt = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    window.addEventListener("beforeinstallprompt", capturePrompt);
    return () => window.removeEventListener("beforeinstallprompt", capturePrompt);
  }, []);

  async function installPwa() {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallMessage(choice.outcome === "accepted" ? "설치 요청을 완료했습니다." : "설치를 취소했습니다.");
      setInstallPrompt(null);
      return;
    }
    setInstallMessage(
      environment.ios
        ? "Safari의 공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 선택해 주세요."
        : "Chrome 메뉴(⋮)에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 선택해 주세요.",
    );
  }
  const goBack = () => navigateBackWithAnimation(`${base}index.html`);

  return (
    <main className="download-page">
      <header className="download-header">
        <a className="brand" href={`${base}index.html`}><SchoolLogo />복성고</a>
        <button type="button" className="logout" onClick={async () => { await signOut(auth).catch(() => {}); window.location.assign(`${base}index.html`); }}>
          <LogOut />
          로그아웃
        </button>
      </header>
      <div className="download-content">
        <section className="download-intro">
          <span>INSTALL THE APP</span>
          <h1>사용할 기기에 맞게 설치하세요</h1>
          <p>iPhone·iPad·Android 모두 웹 앱으로 안전하고 간편하게 사용할 수 있습니다.</p>
        </section>
        <section className="download-grid">
          <article className="download-card recommended">
            <span className="download-badge">iPhone · iPad · Android · Galaxy Tab 권장</span>
            <h2>웹 앱으로 설치</h2>
            <p>앱 스토어 없이 홈 화면에 설치되며, 사이트가 업데이트되면 최신 기능이 자동으로 적용됩니다.</p>
            <p>아래 다운로드 버튼을 통해 바로 설치 가능합니다.</p>
            <ol>
              <li>Android: Chrome 메뉴(⋮)에서 <b>앱 설치</b> 또는 <b>홈 화면에 추가</b> 또는 <b>홈페이지 우측 하단 다운로드</b> 표시 클릭</li>
              <li>iPhone·iPad: Safari 공유 메뉴에서 <b>홈 화면에 추가</b> 또는 <b>홈페이지 우측 하단 다운로드</b> 표시 클릭</li>
            </ol>
            <button type="button" onClick={installPwa}>웹 앱 설치</button>
            {installMessage && <p className="install-message" role="status">{installMessage}</p>}
          </article>
        </section>
        <section className="download-security">
          <ShieldCheck />
          <div>
            <h2>설치 보안 안내</h2>
            <p>사용자용 앱은 웹 앱(PWA)으로만 배포합니다. 보안 기능을 해제하거나 외부 APK를 설치할 필요가 없습니다.</p>
          </div>
        </section>
      </div>
      <button type="button" className="floating-back" onClick={goBack} aria-label="이전 페이지로 이동" title="뒤로가기">
        <ArrowLeft />
      </button>
      <QuickNav />
    </main>
  );
}
function About() {
  const [siteConfig, setSiteConfig] = useState(defaultConfig);
  useEffect(() => {
    const unsubscribe = onSnapshot(
      doc(db, "settings", "config"),
      (snapshot) => {
        if (snapshot.exists()) {
          setSiteConfig({ ...defaultConfig, ...snapshot.data() });
        }
      },
      (error) => console.warn("사이트 db에서 설정을 불러오지 못했습니다.", error),
    );
    return unsubscribe;
  }, []);
  const legal = {
    terms: document.getElementById("terms-content")?.innerHTML || "",
    privacy: document.getElementById("privacy-content")?.innerHTML || "",
  };
  const contacts = document.getElementById("site-contact-content")?.innerHTML || "";
  const goBack = () => navigateBackWithAnimation(base);
  return (
    <main className="about-page">
      <header className="about-header">
        <a className="brand" href={base}><SchoolLogo />{siteConfig.festivalName}</a>
        <button type="button" className="logout" onClick={async () => { await signOut(auth).catch(() => {}); window.location.assign(base); }}>
          <LogOut />
          로그아웃
        </button>
      </header>
      <div className="about-content">
        <section className="about-intro">
          <span>ABOUT THE SERVICE</span>
          <h1>사이트 정보</h1>
          <p>학교 축제에서 현금과 잔돈 사용을 줄이고, 교내 포인트로 충전·결제·정산을 관리하기 위한 서비스입니다.</p>
        </section>
        <section className="info-card">
          <h2>운영 담당 및 환전소</h2>
          <div dangerouslySetInnerHTML={{ __html: contacts }} />
        </section>
        <section className="legal-grid" aria-live="polite">
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.terms || "<p>이용약관을 불러오는 중입니다…</p>" }} />
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.privacy || "<p>개인정보 수집 안내를 불러오는 중입니다…</p>" }} />
        </section>
        <p className="sync-note"> </p>
      </div>
      <button type="button" className="floating-back" onClick={goBack} aria-label="이전 페이지로 이동" title="뒤로가기">
        <ArrowLeft />
      </button>
      <QuickNav />
    </main>
  );
}
function HomeDashboard({ profile, config }) {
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
function Signup() {
  const [form, setForm] = useState({
      name: "",
      studentId: "",
      email: "",
      password: "",
      confirm: "",
      termsAccepted: false,
      privacyAccepted: false,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [legal, setLegal] = useState(null);
  async function createProfile() {
    await httpsCallable(functions, "provisionUserProfile")({
      name: form.name.trim(),
      studentId: form.studentId.trim(),
      termsAccepted: form.termsAccepted,
      privacyAccepted: form.privacyAccepted,
    });
  }
  function validIdentity() {
    if (!form.name.trim() || !form.studentId.trim()) {
      setError("이름과 학번을 입력해 주세요.");
      return false;
    }
    if (!form.termsAccepted || !form.privacyAccepted) {
      setError("이용약관과 개인정보 수집·이용에 모두 동의해 주세요.");
      return false;
    }
    return true;
  }
  async function submit(e) {
    e.preventDefault();
    if (!validIdentity()) return;
    if (form.password !== form.confirm)
      return setError("비밀번호가 일치하지 않습니다.");
    setBusy(true);
    setError("");
    try {
      const c = await createUserWithEmailAndPassword(
        auth,
        form.email,
        form.password,
      );
      try {
        await createProfile();
      } catch (e) {
        await deleteUser(c.user);
        throw e;
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function oauth(provider) {
    if (!validIdentity()) return;
    setBusy(true);
    setError("");
    try {
      const result = await signInWithPopup(auth, provider);
      const existing = await getDoc(doc(db, "users", result.user.uid));
      if (existing.exists()) {
        await signOut(auth);
        throw new Error(
          "이미 가입된 계정입니다. 로그인 페이지를 이용해 주세요.",
        );
      }
      await createProfile();
    } catch (e) {
      await signOut(auth).catch(() => {});
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <section className="hero">
        <div className="mark">
          <SchoolLogo />
          복성고 축제은행
        </div>
        <h1>
          학생 계정
          <br />
          회원가입
        </h1>
        <p>
          가입을 완료하면 바로 축제은행 기능을 이용할 수 있습니다.
        </p>
      </section>
      <section className="auth-card signup-card">
        <h2>회원가입</h2>
        <p>본인의 정확한 정보를 입력하세요.</p>
        <label>
          이름
          <input
            required
            maxLength="20"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        <label>
          학번
          <input
            required
            maxLength="10"
            placeholder="예: 2901"
            value={form.studentId}
            onChange={(e) =>
              setForm({ ...form, studentId: e.target.value.replace(/\D/g, "") })
            }
          />
        </label>
        <div className="legal-consent">
          <label className="consent-row">
            <input
              type="checkbox"
              checked={form.termsAccepted}
              onChange={(e) =>
                setForm({ ...form, termsAccepted: e.target.checked })
              }
            />
            <span>
              <b>[필수]</b> 이용약관에 동의합니다.
              <button type="button" onClick={() => setLegal("terms")}>
                내용 보기
              </button>
            </span>
          </label>
          <label className="consent-row">
            <input
              type="checkbox"
              checked={form.privacyAccepted}
              onChange={(e) =>
                setForm({ ...form, privacyAccepted: e.target.checked })
              }
            />
            <span>
              <b>[필수]</b> 개인정보 수집·이용에 동의합니다.
              <button type="button" onClick={() => setLegal("privacy")}>
                내용 보기
              </button>
            </span>
          </label>
        </div>
        <form onSubmit={submit}>
          <label>
            이메일
            <input
              type="email"
              required
              autoComplete="username"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          <label>
            비밀번호
            <input
              type="password"
              required
              minLength="6"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <label>
            비밀번호 확인
            <input
              type="password"
              required
              minLength="6"
              autoComplete="new-password"
              value={form.confirm}
              onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            />
          </label>
          {error && <div className="error">{error}</div>}
          <button disabled={busy}>
            {busy ? "가입 처리 중…" : "이메일로 가입"}
          </button>
        </form>
        <ProviderButtons busy={busy} onProvider={oauth} mode="회원가입" />
        <a className="auth-link" href={base}>
          로그인으로 돌아가기
        </a>
        {legal && <LegalModal type={legal} onClose={() => setLegal(null)} />}
      </section>
    </main>
  );
}
function PaymentAuditList() {
  const [rows, setRows] = useState([]), [more, setMore] = useState(true), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    setBusy(true);
    try {
      const call = httpsCallable(functions, "listPaymentAudit");
      const { data } = await call({ before: rows.at(-1)?.transactionId ?? null });
      setRows([...rows, ...data.rows]);
      setMore(data.more);
      setMessage(data.rows.length || rows.length ? "" : "기록된 결제가 없습니다.");
    } catch (e) { setMessage(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h2>전체 결제·환불 로그</h2>
    {rows.map(row => <div key={row.transactionId}>
      <strong>{types[row.event] || row.event} · {won(row.amount)}</strong>
      <p>{new Date(row.at).toLocaleString("ko-KR")} · {row.boothName}</p>
      <p>출발 {row.fromUid} → 도착 {row.toUid}</p><p>결제 코드 {row.paymentCode}</p>
    </div>)}
    {more && <button disabled={busy} onClick={load}>{rows.length ? "더 보기" : "전체 로그 조회"}</button>}
    <p role="status">{message}</p>
  </section>;
}
function HistoryList({ uid, admin = false, canPay = false, canCancel = false }) {
  const [items, setItems] = useState([]), [reversals, setReversals] = useState([]);
  useEffect(() => {
    const q = admin
      ? query(
          collection(db, "transactions"),
          orderBy("createdAt", "desc"),
          limit(100),
        )
      : query(
          collection(db, "transactions"),
          where("participantUids", "array-contains", uid),
          orderBy("createdAt", "desc"),
          limit(30),
        );
    return onSnapshot(
      q,
      (s) => setItems(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {},
    );
  }, [uid, admin]);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      query(collection(db, "cancellationRequests"), where("participantUids", "array-contains", uid), limit(30)),
      (s) => setReversals(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))),
      () => {},
    );
  }, [uid, admin]);
  async function requestCancellation(transactionId, kind) {
    const label = kind === "refund" ? "환불" : "결제 취소";
    if (!window.confirm(`${label}를 요청합니까? 결제 상대방이 동의하면 포인트가 즉시 되돌아갑니다.`)) return;
    try {
      const call = httpsCallable(functions, "createPaymentReversalRequest", { limitedUseAppCheckTokens: true });
      await call({ transactionId, kind });
      window.alert(`${label} 요청이 접수되었습니다. 상대방의 동의가 필요합니다.`);
    } catch (e) { window.alert(friendlyError(e)); }
  }
  async function refundReservation(transactionId) {
    if (!window.confirm("조리 시작 전이면 예약을 취소하고 결제한 포인트를 돌려받습니다. 환불을 요청할까요?")) return;
    try {
      const call = httpsCallable(functions, "requestReservationRefund", { limitedUseAppCheckTokens: true });
      const { data } = await call({ transactionId });
      window.alert(({ processing: "조리 상태를 확인 중입니다.", approved: "환불이 완료되었습니다.", declined: "조리가 시작되었거나 이미 종료된 예약입니다." })[data.status]);
    } catch (e) { window.alert(friendlyError(e)); }
  }
  async function respondToCancellation(request, approved) {
    const label = request.kind === "refund" ? "환불" : "결제 취소";
    if (!window.confirm(approved ? `${label} 요청에 동의합니까? 동의하면 포인트가 즉시 되돌아갑니다.` : `${label} 요청을 거절합니까?`)) return;
    try {
      const call = httpsCallable(functions, "respondPaymentReversal", { limitedUseAppCheckTokens: true });
      await call({ transactionId: request.transactionId, approve: approved });
      window.alert(approved ? "동의가 완료되어 포인트를 되돌렸습니다." : "요청을 거절했습니다.");
    } catch (e) { window.alert(friendlyError(e)); }
  }
  return (
    <section className="panel">
      <h2>결제 내역</h2>
      {canPay && <a className="pay-now" href={`${base}payment.html`}><QrCode /> 결제하기</a>}
      <div className="list">
        {!items.length && (
          <div className="empty">아직 결제 내역이 없습니다.</div>
        )}
        {items.map((x) => {
          const reversal = reversals.find((r) => r.transactionId === x.id);
          const label = reversal?.kind === "refund" ? "환불" : "결제 취소";
          const isRequester = reversal?.requesterUid === uid;
          const returning = ["cancellation", "refund"].includes(x.type);
          const outgoing = returning ? x.boothUid === uid : x.payerUid === uid;
          return (
          <div className="row" key={x.id}>
            <div className={`icon ${x.type}`}>
              <Banknote />
            </div>
            <div>
              <b>{x.boothName || types[x.type] || x.type}</b>
              <small>
                {types[x.type]} ·{" "}
                {x.createdAt?.toDate?.().toLocaleString("ko-KR") || "처리 중"}
              </small>
            </div>
            <strong className={outgoing ? "minus" : "plus"}>
              {outgoing ? "-" : "+"}
              {won(x.amount)}
            </strong>
            {x.type === "reservation_payment" && x.payerUid === uid && (reversal
              ? (reversal.status === "processing"
                ? <button className="secondary" onClick={() => refundReservation(x.id)}>환불 처리 상태 다시 확인</button>
                : <small>{({ approved: "환불 완료", declined: "환불 불가 · 조리 시작 또는 종료" })[reversal.status]}</small>)
              : <button className="secondary" onClick={() => refundReservation(x.id)}>예약 포인트 환불</button>)}
            {canCancel && x.type === "payment" && !reversal && <span className="transaction-actions"><button className="secondary" onClick={() => requestCancellation(x.id, "refund")}>환불 요청</button><button className="secondary" onClick={() => requestCancellation(x.id, "cancellation")}>결제 취소 요청</button></span>}
            {canCancel && x.type === "payment" && reversal?.status === "awaiting_consent" && isRequester && <small className="consent-state">{label} · 상대방 동의 대기</small>}
            {canCancel && x.type === "payment" && reversal?.status === "awaiting_consent" && !isRequester && <span className="transaction-actions"><button onClick={() => respondToCancellation(reversal, true)}>동의</button><button className="danger" onClick={() => respondToCancellation(reversal, false)}>거절</button></span>}
            {canCancel && x.type === "payment" && reversal?.status === "approved" && <small className="consent-state">{label} · 처리 완료</small>}
            {canCancel && x.type === "payment" && reversal?.status === "declined" && <small className="consent-state">{label} · 상대방이 거절함</small>}
          </div>
        );
        })}
      </div>
    </section>
  );
}
function AccessDenied() {
  return <main className="pending"><ShieldCheck /><h1>접근 권한이 없습니다</h1><p>이 페이지는 현재 계정의 권한으로 이용할 수 없습니다.</p><a className="about-button" href={`${base}index.html`}>홈으로 돌아가기</a></main>;
}
function Scanner({ onRead, onClose }) {
  const video = useRef(null),
    controls = useRef(null),
    onReadRef = useRef(onRead),
    [error, setError] = useState("");
  useEffect(() => {
    onReadRef.current = onRead;
  }, [onRead]);
  useEffect(() => {
    let live = true;
    // QR 스캐너 라이브러리(약 400KB)는 스캐너를 열 때만 불러온다.
    import("@zxing/browser")
      .then(({ BrowserQRCodeReader }) => {
        if (!live) return undefined;
        return new BrowserQRCodeReader().decodeFromConstraints(
        { video: { facingMode: { ideal: "environment" } } },
        video.current,
        (result, err, ctl) => {
          controls.current = ctl;
          if (result && live) {
            try {
              const qr = parseOrderQr(result.getText());
              live = false;
              ctl.stop();
              onReadRef.current(qr);
            } catch (e) {
              setError(e.message);
            }
          }
        },
      );
      })
      .then((ctl) => {
        if (!ctl) return;
        controls.current = ctl;
        // 라이브러리를 불러오는 사이에 스캐너가 닫혔다면 카메라를 바로 끈다.
        if (!live) ctl.stop();
      })
      .catch((e) =>
        setError(
          e.name === "NotAllowedError"
            ? "카메라 사용 권한이 필요합니다."
            : "카메라를 시작할 수 없습니다.",
        ),
      );
    return () => {
      live = false;
      controls.current?.stop();
    };
  }, []);
  return (
    <div className="scanner">
      <div className="scanner-head">
        <h3>결제 QR 스캔</h3>
        <button type="button" className="secondary" onClick={onClose}>
          닫기
        </button>
      </div>
      <video ref={video} muted playsInline />
      <p>{error || "QR 코드를 비춰 주세요."}</p>
    </div>
  );
}
function Pay({ profile, config }) {
  const [invoice, setInvoice] = useState(null),
    [reservationCheckout, setReservationCheckout] = useState(null),
    [externalCheckout, setExternalCheckout] = useState(null),
    [scanning, setScanning] = useState(false),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  async function read(q) {
    setScanning(false);
    setBusy(true);
    try {
      const order = await getDoc(doc(db, "orders", q.orderId));
      if (!order.exists()) throw new Error("존재하지 않는 주문 QR입니다.");
      const data = order.data();
      if (data.shopUid !== q.shopId || data.status !== "pending")
        throw new Error("이미 사용되었거나 사용할 수 없는 주문 QR입니다.");
      if (data.expiresAt?.toMillis?.() <= Date.now())
        throw new Error("만료된 주문 QR입니다.");
      if (data.amount < config.minPayment || data.amount > config.maxPayment)
        throw new Error(`결제 가능 금액은 ${won(config.minPayment)}~${won(config.maxPayment)}입니다.`);
      setInvoice({ id: order.id, ...data });
      setMsg("");
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const orderId = params.get("orderId"), shopId = params.get("shopId");
    const checkoutId = params.get("checkout");
    const externalCheckoutId = params.get("externalCheckout");
    const hasQrOrder = Boolean(orderId || shopId);
    const requestedTargets = [hasQrOrder, Boolean(checkoutId), Boolean(externalCheckoutId)].filter(Boolean).length;
    if ((orderId && !shopId) || (!orderId && shopId) || requestedTargets > 1) {
      setMsg("결제 링크에는 하나의 결제 요청만 포함되어야 합니다. 링크를 다시 확인해 주세요.");
      return;
    }
    if (hasQrOrder) {
      void read({ orderId, shopId });
      return;
    }
    if (checkoutId) {
      setBusy(true);
      httpsCallable(functions, "getReservationCheckout")({ checkoutId })
        .then((result) => { setReservationCheckout(result.data.checkout); setMsg(""); })
        .catch((error) => setMsg(friendlyError(error)))
        .finally(() => setBusy(false));
      return;
    }
    if (externalCheckoutId) {
      setBusy(true);
      httpsCallable(functions, "getExternalCheckout")({ checkoutId: externalCheckoutId })
        .then((result) => { setExternalCheckout(result.data.checkout); setMsg(""); })
        .catch((error) => setMsg(friendlyError(error)))
        .finally(() => setBusy(false));
    }
  }, []);
  async function pay(e) {
    e.preventDefault();
    const payable = externalCheckout || reservationCheckout || invoice;
    if (!payable || !config.paymentsEnabled) return;
    if (payable.amount > profile.balance) return setMsg("잔액이 부족합니다.");
    setBusy(true);
    setMsg("");
    try {
      if (reservationCheckout) {
        const result = await httpsCallable(functions, "payReservationCheckout", { limitedUseAppCheckTokens: true })({ checkoutId: reservationCheckout.id });
        location.assign(result.data.returnUrl);
        return;
      }
      if (externalCheckout) {
        const result = await httpsCallable(functions, "payExternalCheckout", { limitedUseAppCheckTokens: true })({ checkoutId: externalCheckout.id });
        location.assign(result.data.returnUrl);
        return;
      }
      await httpsCallable(functions, "processOrderPayment", { limitedUseAppCheckTokens: true })({ orderId: invoice.id });
      void writeOperationalLog("payment_completed", `${invoice.id}:${invoice.amount}`);
      setInvoice(null);
      setMsg("결제가 완료되었습니다.");
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel pay">
      <h2>{externalCheckout ? "외부 사이트 결제" : reservationCheckout ? "먹거리 예약 결제" : "QR 결제"}</h2>
      {!config.paymentsEnabled ? (
        <div className="error">현재 결제가 중지되어 있습니다.</div>
      ) : (
        <>
          {scanning ? (
            <Scanner onRead={read} onClose={() => setScanning(false)} />
          ) : !invoice && !reservationCheckout && !externalCheckout ? (
            <div className="scan-start">
              <Camera />
              <h3>부스의 결제 QR을 스캔하세요</h3>
              <p>카메라 사용 권한을 허용해야 합니다.</p>
              <button onClick={() => setScanning(true)}>
                <QrCode /> QR 스캔 시작
              </button>
            </div>
          ) : (
            <form onSubmit={pay} className="invoice">
              <div className="invoice-title">
                <span>결제 상점</span>
                <strong>{externalCheckout ? externalCheckout.merchantName : reservationCheckout ? "복성고 먹거리 예약" : invoice.shopName}</strong>
              </div>
              <div className="invoice-amount">
                <span>결제 금액</span>
                <strong>{won((externalCheckout || reservationCheckout || invoice).amount)}</strong>
              </div>
              <p>{externalCheckout ? `주문: ${externalCheckout.title}` : reservationCheckout ? `예약 메뉴: ${reservationCheckout.menuName}` : `상품: ${invoice.productName} ${invoice.quantity}개`}</p>
              <button disabled={busy}>
                {busy ? "결제 처리 중…" : `${won((externalCheckout || reservationCheckout || invoice).amount)} 결제`}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => externalCheckout || reservationCheckout ? location.assign(`${base}index.html`) : setInvoice(null)}
              >
                {externalCheckout || reservationCheckout ? "은행 홈으로" : "다시 스캔"}
              </button>
            </form>
          )}
        </>
      )}
      {msg && <p className="notice">{msg}</p>}
    </section>
  );
}
function Shop({ profile, config }) {
  const [products, setProducts] = useState([]),
    [selected, setSelected] = useState(null),
    [quantity, setQuantity] = useState(1),
    [form, setForm] = useState({ name: "", price: "" }),
    [order, setOrder] = useState(null),
    [msg, setMsg] = useState("");
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "shops", profile.id, "products"), orderBy("createdAt", "desc")),
        (s) => setProducts(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setMsg("상품 목록을 불러올 수 없습니다."),
      ),
    [profile.id],
  );
  const total = selected ? selected.price * quantity : 0;
  async function addProduct(e) {
    e.preventDefault();
    const price = validAmount(form.price, config.maxPayment);
    if (!form.name.trim() || !price) return setMsg("상품명과 올바른 가격을 입력하세요.");
    try {
      await addDoc(collection(db, "shops", profile.id, "products"), {
        name: form.name.trim().slice(0, 40),
        price,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setForm({ name: "", price: "" });
      setMsg("상품을 등록했습니다.");
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }
  function selectProduct(product) {
    if (!product.active) return;
    setOrder(null);
    setSelected(product);
    setQuantity(1);
  }
  async function createOrder() {
    if (!selected || !config.paymentsEnabled) return;
    try {
      const orderRef = doc(collection(db, "orders"));
      const seconds = Math.min(Math.max(Number(config.qrExpirySeconds || 180), 60), 300);
      await setDoc(orderRef, { shopUid: profile.id, shopName: profile.name, productId: selected.id, productName: selected.name, quantity, amount: total, status: "pending", createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + seconds * 1000) });
      void writeOperationalLog("order_qr_created", `${orderRef.id}:${total}`);
      setOrder({ id: orderRef.id, amount: total });
      setMsg(`주문 QR을 만들었습니다. ${seconds}초 동안 한 번만 결제할 수 있습니다.`);
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }
  return (
    <>
      <section className="balance">
        <span>현재 누적 매출</span>
        <strong>{won(profile.balance)}</strong>
        <small>{profile.name}</small>
      </section>
      <section className="panel shop-products">
        <h2>상품 및 가격 등록</h2>
        <form className="product-form" onSubmit={addProduct}>
          <input maxLength="40" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="상품명" />
          <input inputMode="numeric" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value.replace(/\D/g, "") })} placeholder="가격" />
          <button>상품 등록</button>
        </form>
        <div className="product-list">
          {!products.length && <div className="empty">등록된 상품이 없습니다.</div>}
          {products.map((product) => (
            <div className="row" key={product.id}>
              <div><b>{product.name}</b><small>{won(product.price)} · {product.active === false ? "판매 중지" : "판매 중"}</small></div>
              <button className="secondary" onClick={() => selectProduct(product)} disabled={product.active === false}>QR 상품 선택</button>
              <button className="danger" onClick={() => deleteDoc(doc(db, "shops", profile.id, "products", product.id))}>삭제</button>
            </div>
          ))}
        </div>
      </section>
      <section className="panel booth-pay">
        <h2>주문 QR 생성</h2>
        <div className="booth-grid">
          <div>
            <h3>QR 상품 선택</h3>
            {!selected && <p className="empty">위에서 QR로 만들 상품 하나를 선택하세요.</p>}
            {selected && <div className="cart-row"><span>{selected.name}</span><span>{won(selected.price)}</span><button className="secondary" onClick={() => setQuantity((n) => Math.max(1, n - 1))}>-</button><b>{quantity}</b><button className="secondary" onClick={() => setQuantity((n) => Math.min(20, n + 1))}>+</button></div>}
            <div className="cart-total"><span>결제 금액</span><strong>{won(total)}</strong></div>
            <button disabled={!selected || !config.paymentsEnabled} onClick={createOrder}>결제 QR 만들기</button>
            <small>QR 1개에는 선택한 상품 하나만 담기며, 가격은 등록 상품 문서에서 검증됩니다.</small>
          </div>
          <div className="qr-box">
            {order && config.paymentsEnabled ? (
              <>
                <QRCodeSVG value={makeOrderQr({ orderId: order.id, shopId: profile.id })} size={230} level="M" />
                <strong>{won(order.amount)}</strong>
                <span>학생이 QR 결제 페이지에서 스캔합니다.</span>
              </>
            ) : (
              <div className="qr-placeholder">
                <QrCode />
                <span>
                  {config.paymentsEnabled
                    ? "주문을 만든 뒤 QR을 표시합니다."
                    : "현재 결제가 중지됨"}
                </span>
              </div>
            )}
          </div>
        </div>
      </section>
      <ExternalMerchantIntegration />
      {msg && <p className="notice">{msg}</p>}
      <HistoryList uid={profile.id} canCancel />
    </>
  );
}
function ExternalMerchantIntegration() {
  const [form, setForm] = useState({ displayName: "", siteUrl: "", callbackUrl: "", returnUrl: "", studentId: "", contactName: "", contact: "", purpose: "", codespaceUrl: "", backend: "", hasApiKey: false, publicApiKey: "" }),
    [integration, setIntegration] = useState(null),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(true);
  const load = async () => {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "getMyExternalMerchantIntegration")();
      const item = result.data?.request;
      setIntegration(item || null);
      if (item) setForm({ displayName: item.displayName || "", siteUrl: item.siteUrl || "", callbackUrl: item.callbackUrl || "", returnUrl: item.returnUrl || "", studentId: item.studentId || "", contactName: item.contactName || "", contact: item.contact || "", purpose: item.purpose || "", codespaceUrl: item.codespaceUrl || "", backend: item.backend || "", hasApiKey: item.hasApiKey === true, publicApiKey: item.publicApiKey || "" });
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg("");
    try {
      await httpsCallable(functions, "submitExternalMerchantIntegration", { limitedUseAppCheckTokens: true })(form);
      setMsg("외부 사이트 연동 신청을 제출했습니다. 1급 관리자의 승인을 기다려 주세요.");
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  const active = integration?.status === "approved";
  return <section className="panel external-integration">
    <h2>외부 사이트 연결</h2>
    <p>키오스크에서 축제은행 결제를 사용하려면 연동을 신청하세요. 승인된 상점 계정으로 주문을 만들고 상태를 확인할 수 있습니다.</p>
    {active ? <div className="success"><b>연동 승인 완료</b><br />Merchant ID: {integration.merchantId}<br />API Key와 콜백 검증값은 보안상 이 화면에 다시 표시되지 않습니다. 1급 관리자에게 재발급을 요청하세요.</div> : <form onSubmit={submit}>
      <label>담당자 학번<input required pattern="[0-9]{4,5}" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} /></label>
      <label>담당자 이름<input required maxLength="60" value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} /></label>
      <label>담당자 연락처<input required maxLength="100" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></label>
      <label>사용 목적<textarea className="external-purpose" required rows="1" maxLength="500" value={form.purpose} onChange={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; setForm({ ...form, purpose: e.target.value }); }} /></label>
      <label>Codespace 주소<input required type="url" value={form.codespaceUrl} onChange={(e) => setForm({ ...form, codespaceUrl: e.target.value })} /></label>
      <label>백엔드 프로그램<input required maxLength="100" placeholder="예: Firebase, Supabase, 없음" value={form.backend} onChange={(e) => setForm({ ...form, backend: e.target.value })} /></label>
      <label>신청자 측 API 키 발급 여부<select value={form.hasApiKey ? "yes" : "no"} onChange={(e) => setForm({ ...form, hasApiKey: e.target.value === "yes", publicApiKey: "" })}><option value="no">발급하지 않음</option><option value="yes">발급함</option></select></label>
      {form.hasApiKey && <label>신청자 측 공개 API 키<input required maxLength="2048" value={form.publicApiKey} onChange={(e) => setForm({ ...form, publicApiKey: e.target.value })} /></label>}
      <label>연동 이름<input required maxLength="60" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="예: 복성고 먹거리 예약" /></label>
      <label>외부 사이트 주소<input required type="url" value={form.siteUrl} onChange={(e) => setForm({ ...form, siteUrl: e.target.value })} placeholder="https://example.com" /></label>
      <label>결제 완료 콜백 URL (선택)<input type="url" value={form.callbackUrl} onChange={(e) => setForm({ ...form, callbackUrl: e.target.value })} placeholder="https://example.com/api/bank/payment-callback" /></label>
      <label>결제 후 복귀 URL (선택)<input type="url" value={form.returnUrl} onChange={(e) => setForm({ ...form, returnUrl: e.target.value })} placeholder="https://example.com/payment/result" /></label>
      <button disabled={busy}>{busy ? "불러오는 중…" : integration?.status === "rejected" ? "연동 재신청" : "외부 사이트 연동 신청"}</button>
    </form>}
    {integration && !active && <p className={integration.status === "rejected" ? "error" : "hint"}>상태: {integration.status === "pending" ? "승인 대기" : "반려"}{integration.rejectionReason ? ` · ${integration.rejectionReason}` : ""}</p>}
    <details className="external-guide">
      <summary>외부 사이트 연동 신청·구현 방법</summary>
      <p>키오스크는 축제은행 Firebase Authentication의 승인된 상점 계정으로 로그인하고 App Check를 초기화한 후 <code>createKioskOrder</code>와 <code>getKioskOrder</code>를 호출합니다. 반환된 QR 문자열을 QR 코드로 표시하고, 주문 상태를 조회해 결제를 확인하세요. 키오스크 도메인은 Firebase Authentication과 App Check 제공업체에 등록해야 합니다.</p>
      <ol>
        <li>상점 권한 계정으로 사이트 주소를 등록합니다. 콜백과 복귀 URL은 서버 간 연동에만 필요합니다.</li>
        <li>1급 관리자가 신청 내용을 확인한 뒤 Merchant ID와 API Key를 한 번만 발급합니다. API Key는 브라우저 코드나 GitHub 저장소에 넣지 말고 서버 환경 변수에만 저장합니다.</li>
        <li>외부 사이트 서버가 주문마다 <code>createExternalCheckout</code>에 Merchant ID, API Key, 주문 번호, 상품명, 금액을 POST로 전송합니다. 응답의 결제 URL로 사용자를 이동시킵니다.</li>
        <li>결제 뒤 축제은행이 등록한 Callback URL로 서명된 결과를 보냅니다. 외부 서버는 콜백 검증값과 서명을 확인하고, <code>bankTransactionId</code>를 고유 키로 저장해 같은 콜백이 재전송되어도 주문을 한 번만 결제 완료로 변경해야 합니다.</li>
      </ol>
      <p><b>Firebase 예시:</b> Cloud Functions 또는 Cloud Run에서 API Key를 Secret Manager·Functions Secret으로 읽습니다. <b>Supabase 예시:</b> Edge Function의 환경 변수에 API Key를 저장하고, 브라우저가 아닌 Edge Function에서 축제은행 API를 호출합니다.</p>
      <p>결제 URL은 <code>https://bokseong.github.io/bank/payment.html?externalCheckout=…</code> 형식으로 발급됩니다. 승인 전에는 외부 결제를 시작할 수 없습니다.</p>
    </details>
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
function AutoTopUp({ profile, config }) {
  const [cart, setCart] = useState(() => Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0]))), [order, setOrder] = useState(null), [queue, setQueue] = useState(null), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false), [now, setNow] = useState(Date.now());
  const enabled = config.autoTopupEnabled === true && config.topupEnabled !== false;
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (!profile?.id) return undefined;
    return onSnapshot(query(collection(db, "topUpOrders"), where("uid", "==", profile.id), orderBy("createdAt", "desc"), limit(1)), (snap) => {
      const latest = snap.docs[0];
      if (latest) setOrder({ id: latest.id, ...latest.data() });
    }, () => setMsg("최근 충전 요청을 불러올 수 없습니다."));
  }, [profile?.id]);
  async function copy(value, label) {
    try { await navigator.clipboard.writeText(String(value)); setMsg(`${label}을(를) 복사했습니다.`); }
    catch { setMsg("복사하지 못했습니다. 길게 눌러 직접 복사해 주세요."); }
  }
  async function createOrder(e) {
    e.preventDefault();
    const requestedPoints = AUTO_TOPUP_PACKAGES.reduce((sum, amount) => sum + amount * Number(cart[amount] || 0), 0);
    if (!requestedPoints || requestedPoints > 20000) return setMsg("상품권 구매 금액은 한 번에 1,000원 이상, 20,000원 이하로 선택해 주세요.");
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "createTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ packageQuantities: cart });
      if (result.data?.queued) {
        setQueue({ id: result.data.queueId, sequence: result.data.sequence, position: 1 });
        setCart(Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0])));
        setMsg("현재 같은 충전 금액 신청자가 많습니다. 대기열에 등록했으며, 고유 금액이 생기면 선착순으로 자동 배정합니다.");
        return;
      }
      setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
      setCart(Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0])));
      setMsg("고유 입금 금액을 발급했습니다. 안내 금액 그대로 송금해 주세요.");
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function claimQueue() {
    if (!queue?.id || busy) return;
    try {
      const result = await httpsCallable(functions, "claimQueuedTopUpOrderV2", { limitedUseAppCheckTokens: true })({ queueId: queue.id });
      if (result.data?.queued) {
        setQueue((current) => current ? { ...current, position: result.data.position || current.position } : current);
        return;
      }
      if (result.data?.orderId && result.data?.expiresAt) {
        setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
        setQueue(null);
        setMsg("대기열 순서가 되어 고유 입금 금액을 배정했습니다. 안내 금액 그대로 송금해 주세요.");
      }
    } catch (error) { setMsg(friendlyError(error)); }
  }
  useEffect(() => {
    if (!queue?.id) return undefined;
    void claimQueue();
    const timer = window.setInterval(() => void claimQueue(), 15000);
    return () => window.clearInterval(timer);
  }, [queue?.id]);
  const requestedPoints = Number(order?.requestedPoints || 0);
  const transferAmount = Number(order?.transferAmount || 0);
  const expired = order?.expiresAt?.toMillis?.() && order.expiresAt.toMillis() < now;
  return <>
    <section className="panel auto-topup">
      <h2>일반회원 상품권 구매·자동 충전</h2>
      <p><b>{profile.name}</b> 본인 계정에만 충전됩니다. 입금자명을 바꾸지 않아도 됩니다. 시스템이 발급한 <b>정확한 입금 금액</b>을 학생회 계좌로 송금하면, 운영 기기의 은행 입금 알림과 자동으로 대조해 선택한 포인트를 지급합니다.</p>
      {!enabled && <p className="error">자동 계좌 충전이 아직 준비되지 않았습니다. 운영 기기 연결 상태를 관리자에게 확인해 주세요.</p>}
      <form onSubmit={createOrder}>
        <fieldset className="topup-package-grid" disabled={!enabled || busy}>
          <legend>구매할 상품권 <small>합계 {won(AUTO_TOPUP_PACKAGES.reduce((sum, amount) => sum + amount * Number(cart[amount] || 0), 0))} / 최대 20,000원</small></legend>
          {AUTO_TOPUP_PACKAGES.map((packageAmount) => <label key={packageAmount}>{won(packageAmount)}<input aria-label={`${won(packageAmount)} 수량`} inputMode="numeric" value={cart[packageAmount] || ""} onChange={(e) => setCart({ ...cart, [packageAmount]: Math.min(20, Number(e.target.value.replace(/\D/g, "") || 0)) })} placeholder="0" /></label>)}
        </fieldset>
        <button disabled={!enabled || busy}>{busy ? "고유 금액을 발급하는 중…" : "입금 금액 발급"}</button>
      </form>
      <p className="hint">1,000원·5,000원·10,000원·15,000원·20,000원 상품권을 함께 선택할 수 있습니다. 합계가 20,000원을 넘거나 현금 충전이 필요하면 기부 부스에 문의해 주세요.</p>
    </section>
    {queue && <section className="panel topup-order"><h2>고유 금액 배정 대기</h2><p>현재 같은 충전 금액의 고유 코드가 모두 사용 중입니다. 사용자가 많으니 잠시 기다려 주세요.</p><p><b>대기 순번: {queue.position || 1}번</b> · 고유 금액이 생기면 최대 15초 안에 선착순으로 배정합니다.</p><button type="button" className="secondary" onClick={claimQueue}>지금 다시 확인</button></section>}
    {order && <section className="panel topup-order">
      <h2>{order.status === "paid" ? "충전 완료" : expired ? "입금 기한 만료" : "송금 안내"}</h2>
      {order.status === "paid" ? <p className="success">{requestedPoints.toLocaleString("ko-KR")}P가 자동 충전되었습니다. 지갑 잔액과 거래 내역에서 확인해 주세요.</p> : <>
        <div className="topup-amount"><span>반드시 송금할 고유 금액</span><strong>{won(transferAmount)}</strong><small>충전 포인트: {requestedPoints.toLocaleString("ko-KR")}P · 적용 혜택: {won(Number(order.subsidyAmount || 0))}</small></div>
        <dl className="topup-details">
          <div><dt>받는 계좌</dt><dd>{order.bankAccountLabel || config.bankAccountLabel}</dd></div>
          <div><dt>계좌번호</dt><dd>{order.bankAccountNumber || config.bankAccountNumber || "관리자 설정 필요"}</dd></div>
          <div><dt>고유 차감액</dt><dd>{won(Number(order.subsidyAmount || 0))}</dd></div>
          <div><dt>입금 기한</dt><dd>{order.expiresAt?.toDate?.().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) || "설정 확인 중"}까지</dd></div>
        </dl>
        <div className="topup-actions"><button type="button" className="secondary" onClick={() => copy(transferAmount, "입금 금액")}>금액 복사</button><button type="button" className="secondary" onClick={() => copy(order.bankAccountNumber || config.bankAccountNumber, "계좌번호")}>계좌번호 복사</button></div>
        <p className="hint">어느 은행 앱에서든 평소처럼 송금하면 됩니다. 입금자명·메모는 바꾸지 마세요. 화면에 표시된 고유 금액을 위 기한 안에 송금해야 하며, 만료·불일치 건은 기부 부스에 문의해 주세요.</p>
      </>}
    </section>}
    {msg && <p className="notice">{msg}</p>}
  </>;
}
function DepositReview() {
  const [orders, setOrders] = useState([]), [reviews, setReviews] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const load = async () => {
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "listPendingTopUpOrdersV2", { limitedUseAppCheckTokens: true });
      const result = await call();
      setOrders(result.data?.orders || []);
      setReviews(result.data?.reviews || []);
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function confirmOrder(order) {
    if (!window.confirm(`${order.name} (${order.studentId || "학번 없음"})의 실제 입금 ${won(order.transferAmount)}을 은행 거래내역에서 직접 확인했습니까?\n확정 후에는 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P가 즉시 지급됩니다.`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "confirmTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ orderId: order.id, confirmedAmount: order.transferAmount });
      setMsg(result.data?.state === "already_confirmed" ? "이미 처리된 충전 요청입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function extendOrder(order) {
    if (!window.confirm(`${order.name}의 고유 입금 금액 유효 시간을 한 번 연장합니까?`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "extendTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ orderId: order.id });
      setMsg(`${order.name}의 입금 기한을 ${new Date(result.data.expiresAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}까지 연장했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function resolveReview(review) {
    const order = review.order;
    if (!order) return setMsg("이 알림에는 연결된 충전 요청이 없습니다. 은행 거래내역을 보관하고 기부 부스에 문의해 주세요.");
    if (!window.confirm(`${order.name} (${order.studentId || "학번 없음"})의 ${won(review.amount)} 입금 알림을 은행 거래내역과 직접 대조했습니까?\n기한 내 입금 사실이 확인될 때만 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급하세요.`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "resolveTopUpReviewV2", { limitedUseAppCheckTokens: true });
      const result = await call({ eventId: review.id });
      setMsg(result.data?.state === "already_confirmed" ? "이미 처리된 입금 기록입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  return <section className="panel deposit-review">
    <div className="deposit-review-heading"><div><h2>입금 확인</h2><p>은행 거래내역의 입금 금액과 아래 고유 금액이 정확히 일치할 때만 확정하세요. 확정 처리는 감사 로그에 남으며 되돌릴 수 없습니다.</p></div><button className="secondary" disabled={busy} onClick={load}><RefreshCw /> 새로고침</button></div>
    {orders.length === 0 && !busy ? <p className="empty">확인할 보류 충전 요청이 없습니다.</p> : <div className="deposit-order-list">{orders.map((order) => <article className="deposit-order" key={order.id}><div><strong>{order.name}</strong><span>{order.studentId || "학번 미등록"}</span><small>지급 {Number(order.requestedPoints).toLocaleString("ko-KR")}P · 실제 입금 {won(order.transferAmount)} · 차감 {won(Number(order.subsidyAmount || 0))}</small><small>요청 시각 {order.createdAt ? new Date(order.createdAt).toLocaleString("ko-KR") : "확인 중"}</small><small>기한 {order.expiresAt ? new Date(order.expiresAt).toLocaleTimeString("ko-KR") : "확인 중"}{order.extensionCount ? " · 연장됨" : ""}</small></div><div className="deposit-order-actions"><button disabled={busy} onClick={() => confirmOrder(order)}>입금 확인·지급</button><button className="secondary" disabled={busy || order.extensionCount === 1} onClick={() => extendOrder(order)}>1회 기한 연장</button></div></article>)}</div>}
    <div className="deposit-review-heading late-review-heading"><div><h3>입금 알림 검토</h3><p>등록되지 않은 앱이나 지연된 입금 알림입니다. 은행 거래내역을 직접 대조한 뒤에만 지급하세요.</p></div></div>
    {reviews.length === 0 && !busy ? <p className="empty">검토할 입금 알림이 없습니다.</p> : <div className="deposit-order-list">{reviews.map((review) => <article className="deposit-order" key={review.id}><div><strong>{review.order?.name || "연결되지 않은 입금 알림"}</strong><span>{review.order?.studentId || review.senderName || "입금자 정보 없음"}</span><small>알림 금액 {won(review.amount)} · 알림 시각 {review.receivedAt ? new Date(review.receivedAt).toLocaleString("ko-KR") : "확인 불가"}</small><small>{review.order ? `지급 예정 ${Number(review.order.requestedPoints).toLocaleString("ko-KR")}P · 요청 상태 ${review.order.status === "expired" ? "만료" : "대기"}` : "충전 요청 자동 연결 불가"}</small><small>출처 앱: {review.sourcePackage || "확인 불가"}</small><small>검토 사유: {review.reason === "unregistered_source" ? "등록되지 않은 앱" : review.reason === "order_expired" ? "알림 처리 시점에 주문이 만료됨" : review.reason === "received_before_order" ? "주문 생성 전 알림" : "대기 주문을 찾지 못함"}</small></div><div className="deposit-order-actions"><button disabled={busy || !review.order} onClick={() => resolveReview(review)}>은행 내역 대조 후 지급</button></div></article>)}</div>}
    {busy && <p className="hint">충전 요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
// 사용자 목록은 실시간 구독 대신 필요할 때 한 번만 읽는다.
// 축제 중에는 잔액이 계속 바뀌어 전체 구독 시 결제마다 관리자 화면에 읽기 비용이 발생한다.
function useUserList(enabled, field, onError) {
  const [users, setUsers] = useState([]),
    [loading, setLoading] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  async function reload() {
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, "users"), orderBy(field, field === "createdAt" ? "desc" : "asc")));
      setUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch { errorRef.current?.(); } finally { setLoading(false); }
  }
  // 한 사용자만 다시 읽어 목록에 반영한다(권한·잔액 변경 직후).
  async function refreshUser(uid) {
    try {
      const snap = await getDoc(doc(db, "users", uid));
      setUsers((list) => snap.exists() ? list.map((u) => (u.id === uid ? { id: uid, ...snap.data() } : u)) : list.filter((u) => u.id !== uid));
    } catch { /* 다음 새로고침 때 반영된다. */ }
  }
  useEffect(() => { if (enabled) void reload(); }, [enabled, field]);
  return { users, loading, reload, refreshUser };
}
function PointControl({ profile, config }) {
  const [form, setForm] = useState({ uid: "", amount: "", memo: "" }),
    [search, setSearch] = useState(""),
    [msg, setMsg] = useState("");
  const { users, loading, reload, refreshUser } = useUserList(true, "name", () => setMsg("계정 목록을 불러올 수 없습니다."));
  async function adjust(e) {
    e.preventDefault();
    const amount = validAmount(form.amount);
    if (!form.uid || !amount) return setMsg("대상과 올바른 충전 금액을 입력하세요.");
    try {
      if (!window.confirm(`${users.find((u) => u.id === form.uid)?.name || "선택한 사용자"}에게 ${won(amount)}을 충전합니까?`)) return;
      if (!profile || !config?.topupEnabled) throw new Error("현재 포인트 충전이 중지되어 있습니다.");
      await httpsCallable(functions, "adjustUserBalance", { limitedUseAppCheckTokens: true })({ uid: form.uid, amount, memo: form.memo.trim().slice(0, 80) });
      void writeOperationalLog("points_adjusted", `${form.uid}:${amount}`);
      void refreshUser(form.uid);
      setForm({ uid: "", amount: "", memo: "" });
      setMsg("포인트 조절을 기록했습니다.");
    } catch (e) { setMsg(friendlyError(e)); }
  }
  const allowedRoles = isAdmin1(profile) ? ["member", "shop", "admin2", "admin1"] : ["member", "shop"];
  const visibleUsers = users.filter((u) => u.status === "active" && allowedRoles.includes(normalizeRole(u.role)) && `${u.name || ""} ${u.studentId || ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <><section className="panel point-control"><h2>포인트 충전</h2><p>{isAdmin1(profile) ? "1급 관리자는 모든 등급의 계정에 충전할 수 있습니다." : "2급 관리자는 일반회원과 상점 계정에만 충전할 수 있습니다."} 모든 처리는 감사 로그에 남습니다.</p><form onSubmit={adjust}>
    <button type="button" className="secondary" onClick={() => void reload()} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "계정 목록 새로고침"}</button>
    <label>이름·학번 검색<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="예: 홍길동 또는 10101" /></label>
    <label>대상 계정<select required value={form.uid} onChange={(e) => setForm({ ...form, uid: e.target.value })}><option value="">선택하세요</option>{visibleUsers.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.studentId || "학번 없음"} · {roles[normalizeRole(u.role)] || u.role} · {won(u.balance)}</option>)}</select></label>
    <label>충전 금액<input required inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, "") })} placeholder="예: 1000" /></label>
    <label>사유<input maxLength="80" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="예: 환전소 수기 정산" /></label>
    <button>충전 확인 및 저장</button>
  </form>{msg && <p className="notice">{msg}</p>}</section></>;
}
function ProfileChangeRequestForm({ profile }) {
  const [open, setOpen] = useState(false),
    [form, setForm] = useState({ name: profile.name || "", studentId: profile.studentId || "" }),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  useEffect(() => setForm({ name: profile.name || "", studentId: profile.studentId || "" }), [profile.name, profile.studentId]);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      await httpsCallable(functions, "requestProfileChange", { limitedUseAppCheckTokens: true })({
        name: form.name.trim(),
        studentId: form.studentId.replace(/\D/g, ""),
      });
      setOpen(false);
      setMsg("정보 수정 요청을 보냈습니다. 1급 관리자 승인 후 반영됩니다.");
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return <section className="password-reset-section">
    <h3>이름·학번 수정 요청</h3>
    <p>오타가 있으면 수정 요청을 제출하세요. 관리자가 승인하기 전에는 현재 정보가 유지됩니다.</p>
    {!open && <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(true)}>정보 수정 요청</button>}
    {open && <form onSubmit={submit} className="profile-change-form">
      <label>이름<input required maxLength="20" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>학번<input required inputMode="numeric" maxLength="10" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value.replace(/\D/g, "") })} /></label>
      <button disabled={busy}>{busy ? "요청 전송 중…" : "관리자 승인 요청"}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { setOpen(false); setForm({ name: profile.name || "", studentId: profile.studentId || "" }); }}>취소</button>
    </form>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
function UserSettings({ profile }) {
  const [msg, setMsg] = useState(""),
    [withdrawOpen, setWithdrawOpen] = useState(false),
    [password, setPassword] = useState(""),
    [textScale, setTextScale] = useState(readTextScale),
    [busy, setBusy] = useState(false);
  function changeTextScale(value) {
    setTextScale(applyTextScale(value));
    setMsg("글자 크기를 적용했습니다.");
  }
  async function requestPasswordReset() {
    const email = auth.currentUser?.email;
    if (!email) {
      setMsg("비밀번호 재설정 메일을 보낼 이메일 주소가 없습니다.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      await sendPasswordResetEmail(auth, email);
      setMsg(`${email} 주소로 비밀번호 재설정 메일을 보냈습니다. 받은편지함과 스팸함을 확인해 주세요.`);
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function withdraw(e) {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user) return;
    if (isRootAdmin(user)) {
      setMsg("절대 관리자 계정은 이 화면에서 탈퇴할 수 없습니다.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const providerId = user.providerData[0]?.providerId;
      if (providerId === "password") {
        if (!password) throw new Error("탈퇴하려면 비밀번호를 입력해 주세요.");
        await reauthenticateWithCredential(
          user,
          EmailAuthProvider.credential(user.email, password),
        );
      } else if (providerId === "google.com") {
        await reauthenticateWithPopup(user, googleProvider);
      } else if (providerId === "github.com") {
        await reauthenticateWithPopup(user, githubProvider);
      } else {
        throw new Error("이 로그인 방식은 재인증을 지원하지 않습니다.");
      }
      await httpsCallable(functions, "deleteOwnProfile", { limitedUseAppCheckTokens: true })();
      await deleteUser(user);
      setWithdrawOpen(false);
      setPassword("");
      setMsg("회원 탈퇴가 완료되었습니다.");
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel settings-page">
      <h2>내 정보 및 설정</h2>
      <dl>
        <div>
          <dt>이름</dt>
          <dd>{profile.name}</dd>
        </div>
        <div>
          <dt>학번</dt>
          <dd>{profile.studentId || "-"}</dd>
        </div>
        <div>
          <dt>계정</dt>
          <dd>{auth.currentUser?.email}</dd>
        </div>
        <div>
          <dt>권한</dt>
          <dd>{roles[profile.role]}</dd>
        </div>
        <div>
          <dt>잔액</dt>
          <dd>{won(profile.balance)}</dd>
        </div>
      </dl>
      <section className="password-reset-section">
        <h3>글자 크기</h3>
        <p>이 기기에서 웹사이트와 설치형 웹 앱(PWA)의 글자 크기를 조절합니다.</p>
        <label>화면 글자 크기<select value={textScale} onChange={(e) => changeTextScale(e.target.value)}>{TEXT_SCALES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </section>
      <ProfileChangeRequestForm profile={profile} />
      <section className="password-reset-section">
        <h3>비밀번호</h3>
        <p>현재 계정 이메일로 비밀번호 재설정 링크를 보냅니다.</p>
        <button type="button" className="secondary" disabled={busy} onClick={requestPasswordReset}>비밀번호 찾기 및 재설정</button>
      </section>
      {msg && <p className="notice">{msg}</p>}
      {!isRootAdmin(auth.currentUser) && (
        <section className="withdraw-section">
          <h3>회원 탈퇴</h3>
          <p>계정과 내 프로필이 삭제됩니다. 이미 처리된 거래 기록은 정산·감사 목적으로 보존됩니다.</p>
          <button className="danger" type="button" onClick={() => setWithdrawOpen(true)}>회원 탈퇴</button>
        </section>
      )}
      {withdrawOpen && (
        <div className="legal-backdrop" role="presentation" onClick={() => !busy && setWithdrawOpen(false)}>
          <form className="legal-modal withdraw-modal" onSubmit={withdraw} onClick={(e) => e.stopPropagation()}>
            <h2>회원 탈퇴</h2>
            <p>삭제 후에는 같은 계정으로 다시 가입 신청해야 합니다. 탈퇴를 계속하려면 재인증을 진행하세요.</p>
            {auth.currentUser?.providerData[0]?.providerId === "password" && (
              <label>비밀번호<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            )}
            <button className="danger" disabled={busy}>{busy ? "탈퇴 처리 중…" : "계정 삭제 및 탈퇴"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setWithdrawOpen(false)}>취소</button>
          </form>
        </div>
      )}
    </section>
  );
}
function StudentCouncilSummary() {
  const [summary, setSummary] = useState(null), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true); setError("");
    try { setSummary((await httpsCallable(functions, "getStudentCouncilSummary")()).data); }
    catch (e) { setError(friendlyError(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  return <section className="panel">
    <div className="section-heading"><div><h2>학생회 예약 결제 정산</h2><p className="hint">먹거리 예약 시스템을 통해 학생회 계정에 적립된 포인트입니다.</p></div><button className="secondary" type="button" onClick={load} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "새로고침"}</button></div>
    {error ? <p className="error">{error}</p> : <div className="stats">
      <article><span>누적 예약 결제</span><strong>{summary ? won(summary.reservationPaymentTotal) : "-"}</strong></article>
      <article><span>현재 학생회 보유</span><strong>{summary ? won(summary.studentCouncilBalance) : "-"}</strong></article>
      <article><span>결제 건수</span><strong>{summary ? `${summary.reservationPaymentCount}건` : "-"}</strong></article>
    </div>}
    {summary && !summary.merchantReady && <p className="hint">아직 예약 결제가 없어 학생회 예약 계정이 만들어지지 않았습니다.</p>}
  </section>;
}

function PaymentRecoveryAdmin() {
  const [rows, setRows] = useState([]), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function load() {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "listPaymentRecovery")();
      setRows(result.data.rows);
      setMessage("");
    } catch (error) { setMessage(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function retry(row) {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "retryPaymentRecovery", { limitedUseAppCheckTokens: true })({ kind: row.kind, id: row.id });
      await load();
      setMessage(`처리 결과: ${result.data.status}`);
    } catch (error) { setMessage(friendlyError(error)); setBusy(false); }
  }
  const labels = { refund: "예약 환불 처리 중", reservation: "예약 결제 알림 실패", external: "외부 결제 알림 실패", audit: "최근 결제 로그 누락" };
  return <section className="panel"><h2>결제 처리 확인</h2>
    <p>처리 중인 예약 환불, 실패한 결제 알림과 최근 거래 100건의 로그 누락을 확인합니다.</p>
    <button type="button" className="secondary" disabled={busy} onClick={load}>상태 확인</button>
    {rows.map(row => <div className="external-merchant-row" key={row.kind + row.id}><div><b>{labels[row.kind]}</b><small>{row.id}</small>{row.at > 0 && <small>{new Date(row.at).toLocaleString("ko-KR")}</small>}{row.error && <small>{row.error}</small>}</div><button type="button" disabled={busy} onClick={() => retry(row)}>다시 처리</button></div>)}
    {message && <p role="status">{message}</p>}
  </section>;
}

function ExternalMerchantAdmin() {
  const [data, setData] = useState({ requests: [], merchants: [] }),
    [msg, setMsg] = useState(""),
    [issued, setIssued] = useState(null),
    [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try { setData((await httpsCallable(functions, "listExternalMerchantIntegrationsV2")()).data); }
    catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function approve(ownerUid, approved) {
    if (!approved && !window.confirm("이 외부 사이트 연동 신청을 반려합니까?")) return;
    setBusy(true); setMsg("");
    try {
      const result = await httpsCallable(functions, "approveExternalMerchantIntegration", { limitedUseAppCheckTokens: true })({ ownerUid, approved });
      if (approved) setIssued(result.data);
      setMsg(approved ? "연동을 승인하고 새 API Key를 발급했습니다. 아래 값을 담당자에게 안전하게 전달하세요." : "연동 신청을 반려했습니다.");
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function setStatus(merchantId, status) {
    if (!window.confirm(status === "disabled" ? "이 외부 사이트 연동을 중지합니까?" : "이 외부 사이트 연동을 다시 활성화합니까?")) return;
    setBusy(true); setMsg("");
    try { await httpsCallable(functions, "setExternalMerchantStatus", { limitedUseAppCheckTokens: true })({ merchantId, status }); await load(); }
    catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function rotate(merchantId) {
    if (!window.confirm("기존 API Key는 즉시 무효화됩니다. 새 키를 발급합니까?")) return;
    setBusy(true); setMsg("");
    try { setIssued((await httpsCallable(functions, "rotateExternalMerchantApiKey", { limitedUseAppCheckTokens: true })({ merchantId })).data); setMsg("새 API Key를 발급했습니다. 기존 키는 더 이상 사용할 수 없습니다."); }
    catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  return <section className="panel external-admin">
    <div className="section-heading"><div><h2>외부 사이트 연결</h2><p className="hint">상점이 신청한 외부 결제 연동을 승인하고 API Key를 발급합니다.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>새로고침</button></div>
    {issued && <div className="external-secret"><h3>발급 정보 — 지금만 표시됩니다</h3><p>API Key와 콜백 검증값은 외부 사이트의 서버 환경변수에만 저장하세요.</p><label>Merchant ID<input readOnly value={issued.merchantId} /></label><label>API Key<input readOnly value={issued.apiKey} /></label><label>콜백 검증값<input readOnly value={issued.callbackSecret} /></label><label>등록된 Callback URL<input readOnly value={issued.callbackUrl} /></label><label>등록된 복귀 URL<input readOnly value={issued.returnUrl} /></label></div>}
    <h3>승인 대기</h3>
    <div className="list">{!data.requests.filter((item) => item.status === "pending").length && <div className="empty">승인 대기 중인 신청이 없습니다.</div>}{data.requests.filter((item) => item.status === "pending").map((item) => <article className="external-merchant-row" key={item.id}><div><b>{item.displayName}</b><small>{item.shopName} · {item.siteUrl}</small><small>담당자: {item.studentId} {item.contactName} · {item.contact}</small><small>목적: {item.purpose}</small><small>Codespace: {item.codespaceUrl} · 백엔드: {item.backend}</small><small>신청자 API 키: {item.hasApiKey ? item.publicApiKey : "미발급"}</small><small>Callback: {item.callbackUrl}</small><small>복귀: {item.returnUrl}</small></div><div><button disabled={busy} onClick={() => approve(item.ownerUid, true)}>승인·키 발급</button><button className="danger" disabled={busy} onClick={() => approve(item.ownerUid, false)}>반려</button></div></article>)}</div>
    <h3>승인된 외부 사이트</h3>
    <div className="list">{!data.merchants.length && <div className="empty">승인된 외부 사이트가 없습니다.</div>}{data.merchants.map((merchant) => <article className="external-merchant-row" key={merchant.id}><div><b>{merchant.displayName}</b><small>{merchant.id} · {merchant.shopName}</small><small>{merchant.siteUrl}</small><small>상태: {merchant.status === "active" ? "활성" : "중지"}</small></div><div><button className="secondary" disabled={busy} onClick={() => rotate(merchant.id)}>키 재발급</button><button className={merchant.status === "active" ? "danger" : "secondary"} disabled={busy} onClick={() => setStatus(merchant.id, merchant.status === "active" ? "disabled" : "active")}>{merchant.status === "active" ? "연동 중지" : "연동 활성화"}</button></div></article>)}</div>
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
function ProfileChangeRequestAdmin() {
  const [requests, setRequests] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const load = async () => {
    setBusy(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "listProfileChangeRequests", { limitedUseAppCheckTokens: true })();
      setRequests(result.data?.requests || []);
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, []);
  async function review(item, approve) {
    if (!window.confirm(`${item.currentName} (${item.currentStudentId})의 정보를 ${item.requestedName} (${item.requestedStudentId})로 ${approve ? "승인" : "반려"}합니까?`)) return;
    setBusy(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "reviewProfileChangeRequest", { limitedUseAppCheckTokens: true })({ uid: item.uid, approve });
      const state = result.data?.state;
      setMsg(state === "approved" ? "정보 수정 요청을 승인했습니다." : state === "rejected" && result.data?.reason === "student_id_taken" ? "요청 학번이 이미 사용 중이어서 반려했습니다." : "정보 수정 요청을 반려했습니다.");
      await load();
    } catch (error) {
      setMsg(friendlyError(error));
      setBusy(false);
    }
  }
  return <section className="panel profile-change-admin">
    <div className="section-heading"><div><h2>이름·학번 수정 요청</h2><p className="hint">승인 시 학번 중복을 다시 검사한 뒤 계정 정보에 반영합니다.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>새로고침</button></div>
    {!requests.length && !busy && <p className="empty">처리 대기 중인 정보 수정 요청이 없습니다.</p>}
    <div className="list">{requests.map((item) => <article className="external-merchant-row" key={item.id}><div><b>{item.currentName} · {item.currentStudentId}</b><small>변경 요청: {item.requestedName} · {item.requestedStudentId}</small><small>요청 시각: {item.requestedAt ? new Date(item.requestedAt).toLocaleString("ko-KR") : "확인 중"}</small></div><div><button disabled={busy} onClick={() => review(item, true)}>승인</button><button className="danger" disabled={busy} onClick={() => review(item, false)}>반려</button></div></article>)}</div>
    {busy && <p className="hint">요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
function Admin({ config, profile }) {
  const [form, setForm] = useState(config),
    [msg, setMsg] = useState(""),
    [section, setSection] = useState("general"),
    [counts, setCounts] = useState(null);
  const canManage = isAdmin1(profile);
  // 계정 표는 '권한 관리' 탭을 열 때만 읽는다.
  const { users, loading, reload, refreshUser } = useUserList(canManage && section === "roles", "createdAt", () => setMsg("계정 목록을 불러올 수 없습니다."));
  useEffect(() => setForm(config), [config]);
  // 통계는 문서를 내려받지 않고 서버 집계(count)로만 계산한다.
  async function loadCounts() {
    try {
      const usersRef = collection(db, "users");
      const [all, active] = await Promise.all([getCountFromServer(usersRef), getCountFromServer(query(usersRef, where("status", "==", "active")))]);
      setCounts({ total: all.data().count, active: active.data().count });
    } catch { setCounts(null); }
  }
  useEffect(() => { if (canManage && section === "general") void loadCounts(); }, [canManage, section]);
  async function changeRole(u, role) {
    const current = normalizeRole(u.role);
    if (role === current) return;
    // 휴대폰에서 표를 스크롤하다 선택칸을 잘못 건드려도 바로 바뀌지 않게 확인을 받는다.
    const warning = role === "admin1" || role === "admin2" ? "\n관리자 권한은 포인트 충전과 계정 관리 기능을 사용할 수 있습니다." : "";
    if (!window.confirm(`${u.name || "이 계정"}의 권한을 ${roles[current] || current}에서 ${roles[role]}(으)로 변경합니까?${warning}`)) return;
    try {
      await httpsCallable(functions, "updateUserAccess", { limitedUseAppCheckTokens: true })({ uid: u.id, role, status: u.status === "suspended" ? "suspended" : "active" });
      void refreshUser(u.id);
      setMsg(`${u.name} 계정의 권한을 ${roles[role]}(으)로 변경했습니다.`);
    } catch (e) { setMsg(friendlyError(e)); }
  }
  async function changeStatus(u) {
    const status = u.status === "suspended" ? "active" : "suspended";
    if (!window.confirm(`${u.name} 계정을 ${status === "suspended" ? "정지" : "해제"}합니까?`)) return;
    try {
      await httpsCallable(functions, "updateUserAccess", { limitedUseAppCheckTokens: true })({ uid: u.id, role: normalizeRole(u.role), status });
      void refreshUser(u.id);
      setMsg(`${u.name} 계정을 ${status === "suspended" ? "정지" : "해제"}했습니다.`);
    } catch (e) { setMsg(friendlyError(e)); }
  }
  async function save(e) {
    e.preventDefault();
    if (!canManage) return;
    const min = validAmount(form.minPayment),
      max = validAmount(form.maxPayment);
    if (!min || !max || min > max)
      return setMsg("결제 최소·최대 금액을 확인하세요.");
    try {
      await httpsCallable(functions, "saveOperationalConfig", { limitedUseAppCheckTokens: true })({ config: { ...form, minPayment: min, maxPayment: max, maxTopupAmount: validAmount(form.maxTopupAmount) || 50000, qrExpirySeconds: Math.min(Math.max(validAmount(form.qrExpirySeconds) || 180, 60), 300), topupOrderExpirySeconds: Math.min(Math.max(validAmount(form.topupOrderExpirySeconds) || 60, 60), 600) } });
      setMsg("운영 설정이 저장되었습니다.");
      alert("운영 설정이 저장되었습니다.");
    } catch (e) { setMsg(friendlyError(e)); }
  }
  return (
    <>
      <section className="panel admin-menu">
        <h2>관리자 메뉴</h2>
        <div className="admin-menu-buttons">
          <button type="button" className={section === "general" ? "active" : "secondary"} onClick={() => setSection("general")}>일반 관리</button>
          {canManage && <button type="button" className={section === "roles" ? "active" : "secondary"} onClick={() => setSection("roles")}>권한 관리</button>}
          {canManage && <button type="button" className={section === "external" ? "active" : "secondary"} onClick={() => setSection("external")}>외부 사이트 연결</button>}
        </div>
        {!canManage && <p className="hint">2급 관리자는 시스템 이름과 기능 허용 상태만 조회할 수 있습니다.</p>}
      </section>
      {msg && <p className="notice">{msg}</p>}
      {section === "general" && canManage && <>
      <section className="stats">
        <article>
          <span>사용자</span>
          <strong>{counts ? counts.total : "…"}</strong>
        </article>
        <article>
          <span>활성 계정</span>
          <strong>{counts ? counts.active : "…"}</strong>
        </article>
        <article><span>잔여 포인트</span><strong>축제 종료 후 기부</strong></article>
      </section>
      <StudentCouncilSummary />
      <PaymentRecoveryAdmin />
      <form className="panel admin-settings" onSubmit={save}>
        <h2>사이트 운영 설정</h2>
        <label>
          축제은행 이름
          <input
            value={form.festivalName || ""}
            onChange={(e) => setForm({ ...form, festivalName: e.target.value })}
          />
        </label>
        <label>
          전체 공지
          <input
            value={form.announcement || ""}
            onChange={(e) => setForm({ ...form, announcement: e.target.value })}
          />
        </label>
        <div className="toggle-grid">
          {[
            ["systemOpen", "사이트 운영"],
            ["paymentsEnabled", "결제"],
            ["topupEnabled", "충전 신청"],
            ["autoTopupEnabled", "은행 알림 자동 충전"],
            ["refundEnabled", "환불·결제 취소"],
          ].map(([k, label]) => (
            <label className="switch-row" key={k}>
              <b>{label}</b>
              <input
                type="checkbox"
                checked={!!form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.checked })}
              />
            </label>
          ))}
        </div>
        <label>
          자동 충전 입금 기한(초)
          <input inputMode="numeric" value={form.topupOrderExpirySeconds || 60} onChange={(e) => setForm({ ...form, topupOrderExpirySeconds: e.target.value.replace(/\D/g, "") })} />
          <small>60초부터 600초까지 설정할 수 있습니다. 이미 발급된 충전 요청에는 적용되지 않습니다.</small>
        </label>
        <button>운영 설정 저장</button>
      </form>
      </>}
      {section === "general" && !canManage && <section className="panel admin-readonly"><h2>사이트 운영 현황</h2><dl><div><dt>축제은행 이름</dt><dd>{config.festivalName}</dd></div><div><dt>사이트 운영</dt><dd>{config.systemOpen ? "허용" : "중지"}</dd></div><div><dt>결제</dt><dd>{config.paymentsEnabled ? "허용" : "중지"}</dd></div><div><dt>충전 신청</dt><dd>{config.topupEnabled ? "허용" : "중지"}</dd></div><div><dt>은행 알림 자동 충전</dt><dd>{config.autoTopupEnabled ? "허용" : "중지"}</dd></div></dl></section>}
      {canManage && section === "roles" && <>
      <section className="panel">
        <h2>계정 현황</h2>
        <button type="button" className="secondary" onClick={() => void reload()} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "새로고침"}</button>
        <div className="account-table-wrap">
          <table className="account-table">
            <thead>
              <tr><th>이름</th><th>학번</th><th>현재 등급</th><th>포인트</th><th>변경할 등급</th><th>계정 상태</th><th>관리</th></tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name || "-"}</td>
                  <td>{u.studentId || "-"}</td>
                  <td>{roles[normalizeRole(u.role)] || u.role}</td>
                  <td>{won(u.balance)}</td>
                  <td><select aria-label={`${u.name} 변경할 권한`} value={normalizeRole(u.role)} onChange={(e) => changeRole(u, e.target.value)}><option value="member">일반회원</option><option value="shop">상점</option><option value="admin2">2급 관리자</option><option value="deposit_checker">입금 확인 담당자</option><option value="admin1">1급 관리자</option></select></td>
                  <td><span className={`account-status ${u.status === "suspended" ? "suspended" : "active"}`}>{u.status === "suspended" ? "정지" : "활성"}</span></td>
                  <td><button className={u.status === "suspended" ? "secondary" : "danger"} onClick={() => changeStatus(u)}>{u.status === "suspended" ? "정지 해제" : "계정 정지"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel"><h2>정산 안내</h2><p>포인트는 현금으로 환급하거나 출금하지 않습니다. 축제 종료 후 남은 포인트는 지역 불우이웃 돕기 센터에 기부할 예정입니다. 결제 건 환불·결제 취소는 거래 내역에서 상대방 동의로 즉시 처리됩니다.</p></section>
      <ProfileChangeRequestAdmin />
      <HistoryList admin />
      </>}
      {canManage && section === "external" && <ExternalMerchantAdmin />}
    </>
  );
}
function App() {
  useEffect(() => {
    document.documentElement.classList.remove("dark-theme");
    localStorage.removeItem("bokseong-festival-bank-theme");
    applyTextScale(readTextScale());
  }, []);
  const page = location.pathname.split("/").pop() || "index.html";
  if (page === "about.html") return <About />;
  if (page === "download.html") return <DownloadPage />;
  return <AuthenticatedApp />;
}
function AuthenticatedApp() {
  const { loading, user, profile, config, error } = useSession();
  const page = location.pathname.split("/").pop() || "index.html";
  useEffect(() => {
    if (!loading && user && profile && page === "index.html") {
      window.requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
    }
  }, [loading, page, profile?.id, user?.uid]);
  if (loading) return <div className="loading">불러오는 중…</div>;
  if (error)
    return (
      <main className="loading">
        <p>서비스 연결을 완료하지 못했습니다.</p>
        <p className="error">{error}</p>
        <p className="hint">관리자는 Firebase App Check의 웹 앱 등록과 reCAPTCHA 허용 도메인(bokseong.github.io)을 확인해 주세요.</p>
        <button onClick={() => location.reload()}>다시 시도</button>
        {user && <button onClick={() => signOut(auth)}>로그아웃</button>}
      </main>
    );
  if (!user) return <Auth />;
  if (!profile)
    return (
      <div className="loading">
        계정 정보를 생성하는 중입니다.
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </div>
    );
  if (profile.status !== "active")
    return (
      <main className="pending">
        <ShieldCheck />
        <h1>사용할 수 없는 계정입니다</h1>
        <p>계정 상태를 확인하려면 운영자에게 문의해 주세요.</p>
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </main>
    );
  if (!config.systemOpen && !isAdmin1(profile))
    return (
      <main className="pending">
        <ShieldCheck />
        <h1>현재 축제은행 운영 시간이 아닙니다</h1>
        <p>{config.announcement}</p>
        <button onClick={() => signOut(auth)}>로그아웃</button>
      </main>
    );
  let content;
  if (page === "index.html") content = <HomeDashboard profile={profile} config={config} />;
  else if (page === "history.html")
    content = <React.Fragment key={profile.id + profile.role}><HistoryList uid={profile.id} admin={isAdmin2(profile)} canPay={profile.role !== "shop" && !isDepositChecker(profile)} canCancel={["member", "shop"].includes(profile.role)} />{isAdmin2(profile) && <PaymentAuditList />}</React.Fragment>;
  else if (page === "settings.html") content = <UserSettings profile={profile} />;
  else if (page === "admin.html") content = isAdmin2(profile) ? <Admin config={config} profile={profile} /> : <AccessDenied />;
  else if (page === "points.html") content = isAdmin2(profile) ? <PointControl profile={profile} config={config} /> : <AccessDenied />;
  else if (page === "topup.html") content = profile.role === "member" ? <AutoTopUp profile={profile} config={config} /> : <AccessDenied />;
  else if (page === "deposit.html") content = isDepositChecker(profile) || isAdmin1(profile) ? <DepositReview /> : <AccessDenied />;
  else if (page === "booth.html") content = profile.role === "shop" ? <Shop profile={profile} config={config} /> : <AccessDenied />;
  else if (page === "payment.html" && profile.role !== "shop" && !isDepositChecker(profile))
    content = <Pay profile={profile} config={config} />;
  else content = <AccessDenied />;
  const tabs =
    profile.role === "member"
      ? [
          ["index.html", Building2, "홈"],
          ["payment.html", QrCode, "QR 결제"],
          ["topup.html", Banknote, "충전"],
          ["history.html", History, "내역"],
          ["settings.html", Settings, "설정"],
        ]
      : profile.role === "shop"
        ? [
            ["index.html", Building2, "홈"],
            ["booth.html", QrCode, "상점"],
            ["history.html", History, "거래"],
            ["settings.html", Settings, "설정"],
          ]
        : profile.role === "admin2"
          ? [
            ["index.html", Building2, "홈"],
            ["admin.html", ShieldCheck, "관리"],
            ["points.html", Banknote, "포인트"],
            ["history.html", History, "거래"],
            ["settings.html", Settings, "내 정보"],
          ]
          : isDepositChecker(profile)
            ? [
              ["index.html", Building2, "홈"],
              ["deposit.html", ClipboardCheck, "입금 확인"],
              ["settings.html", Settings, "내 정보"],
            ]
          : [
            ["index.html", Building2, "홈"],
            ["admin.html", ShieldCheck, "관리"],
            ["points.html", Banknote, "충전"],
            ["history.html", History, "거래"],
            ["settings.html", Settings, "내 정보"],
          ];
  const goBack = () => navigateBackWithAnimation(`${base}index.html`);
  return (
    <div className={`shell${page === "index.html" ? " home-shell" : ""}`}>
      <header>
        <a
          className="brand"
          href={`${base}index.html`}
        >
          <SchoolLogo />
          {config.festivalName}
        </a>
        <div>
          <span className="header-user">{profile.name || "사용자"}님</span>
          <button className="logout" onClick={() => signOut(auth)}>
            <LogOut />
            로그아웃
          </button>
        </div>
      </header>
      {config.announcement && (
        <div className="announcement">{config.announcement}</div>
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
      <main className="content">{content}</main>
      <button type="button" className="floating-back" onClick={goBack} aria-label="이전 페이지로 이동" title="뒤로가기">
        <ArrowLeft />
      </button>
    </div>
  );
}
function Root() {
  const page = location.pathname.split("/").pop() || "index.html";
  const environment = detectInstallEnvironment();

  useEffect(() => {
    if (!("serviceWorker" in navigator) || environment.nativeApp) return;
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((error) => {
      console.warn("PWA Service Worker를 등록하지 못했습니다.", error);
    });
  }, [environment.nativeApp]);

  return (
    <>
      <App />
      <DownloadShortcut />
      <SiteFooter />
    </>
  );
}
createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

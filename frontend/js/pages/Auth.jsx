import { createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup } from "firebase/auth";
import { CalendarCheck, Map, QrCode } from "lucide-react";
import { useRef, useState } from "react";
import { useActionProgress } from "../app/useActionProgress";
import { InstallLink } from "../components/DownloadShortcut";
import { ProviderButtons } from "../components/ProviderButtons";
import { friendlyError } from "../domain";
import { auth, functions } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { checkPassword } from "../../public/password-defense.js";
import { loginWithKey } from "../app/accountSecurity";
import { PasskeyHelp } from "../components/PasskeyHelp";
import SchoolLogo from "../logo";

export function Auth() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [otherBusy, setBusy] = useState(false),
    [passkeyBusy, setPasskeyBusy] = useState(false),
    [error, setError] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  useActionProgress(emailBusy, "비밀번호 확인 및 로그인·회원가입 처리 중입니다.");
  const passkeyLock = useRef(false);
  const busy = otherBusy || passkeyBusy;
  useActionProgress(passkeyBusy, "패스키로 로그인하는 중입니다. 인증 창이 열리면 본인 인증을 진행해 주세요.");

  async function submit(e) {
    e.preventDefault();
    if (busy || passkeyLock.current) return;
    const address = email.trim();
    if (!address || !password) return setError("이메일과 비밀번호를 입력하세요.");
    setBusy(true);
    setEmailBusy(true);
    setError("");
    try {
      try {
        await checkPassword(functions, httpsCallable, address, password);
      } catch (checkError) {
        setPassword("");
        setError(checkError.message);
        return;
      }
      await signInWithEmailAndPassword(auth, address, password);
    } catch (e) {
      // 하나의 화면에서 기존 계정 로그인과 신규 계정 생성을 처리합니다.
      // 계정이 없을 때만 생성하며, 이메일 인증을 마친 뒤 이름·학번을 요청합니다.
      // 이메일 열거 방지가 켜진 Firebase 프로젝트는 신규 이메일도
      // auth/invalid-credential로 응답할 수 있으므로 두 경우를 함께 처리합니다.
      if (["auth/user-not-found", "auth/invalid-credential"].includes(e.code)) {
        try {
          await createUserWithEmailAndPassword(auth, address, password);
        } catch (createError) {
          setError(createError.code === 'auth/email-already-in-use'
            ? '이메일 또는 비밀번호를 확인하세요. 필요한 경우 비밀번호를 재설정하세요.'
            : friendlyError(createError));
        }
      } else {
        setError(friendlyError(e));
      }
    } finally {
      setBusy(false);
      setEmailBusy(false);
    }
  }
  async function passkey() {
    if (busy || passkeyLock.current) return;
    // Block repeated input even before React renders the modal.
    passkeyLock.current = true;
    setPasskeyBusy(true);
    setError("");
    setPassword("");
    try { await loginWithKey(); }
    catch (error) { setError(friendlyError(error)); }
    finally {
      passkeyLock.current = false;
      setPasskeyBusy(false);
    }
  }
  async function oauth(provider) {
    if (busy || passkeyLock.current) return;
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
    if (busy || passkeyLock.current) return;
    const resetEmail = window.prompt("비밀번호 재설정 메일을 받을 이메일 주소를 입력하세요.", email)?.trim();
    if (!resetEmail) return;
    setBusy(true);
    setError("");
    try {
      await sendPasswordResetEmail(auth, resetEmail);
      setEmail(resetEmail);
      alert("등록된 주소라면 재설정 메일이 전송됩니다. 받은편지함과 스팸함을 확인해 주세요.");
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
          복성페이
        </div>
        <h1>
          축제, 결제부터
          <br />
          지도·예약까지
        </h1>
        <p>포인트 충전과 QR 결제, 부스 지도와 예약을 복성페이 하나로.</p>
        <div className="hero-points">
          <span>
            <QrCode />
            QR 결제·충전
          </span>
          <span>
            <Map />
            부스 지도
          </span>
          <span>
            <CalendarCheck />
            부스 예약
          </span>
        </div>
      </section>
      <section className="auth-card">
        <h2>로그인 · 회원가입</h2>
        <p>처음 로그인하면 자동으로 가입됩니다. 이메일 로그인 전에 Google 비밀번호 유출 검사를 진행합니다.</p>
        <button type="button" disabled={busy} onClick={passkey} aria-busy={passkeyBusy}>
          {passkeyBusy ? "패스키 인증 중…" : "패스키로 로그인"}
        </button>
        <PasskeyHelp busy={busy} failed={error.includes('패스키')} />
        <small className="auth-help">기존 회원은 설정에서 등록한 패스키로 로그인할 수 있습니다.</small>
        <form onSubmit={submit}>
          <label>
            이메일
            <input
              type="email"
              required
              disabled={passkeyBusy}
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
              disabled={passkeyBusy}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <div role="alert" className="error">{error}</div>}
          <button disabled={busy}>
            {otherBusy ? "확인 중…" : "이메일로 로그인 · 회원가입"}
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

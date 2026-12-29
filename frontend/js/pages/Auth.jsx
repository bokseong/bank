import { isAccountSuspended } from "../../public/account-suspension.js";
import { accountEmail } from "../app/accountEmail";
import { createUserWithEmailAndPassword, initializeRecaptchaConfig, signInWithEmailAndPassword, signInWithPopup } from "firebase/auth";
import { CalendarCheck, Map, QrCode } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { useActionProgress } from "../app/useActionProgress";
import { lazyPage } from "../app/lazyPage";
import { ProviderButtons } from "../components/ProviderButtons";
import { friendlyError, loginCounter } from "../domain";
import { auth, functions } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { checkPassword, createPasswordWorker } from "../../public/password-defense.js";
import { loginWithKey } from "../app/accountSecurity";
import { PasskeyHelp } from "../components/PasskeyHelp";
import SchoolLogo from "../logo";

const SignupNotices = lazyPage(() => import("../components/LegalModal"), "SignupNotices");

export function Auth() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [resetBusy, setResetBusy] = useState(false),
    [method, setMethod] = useState(""),
    [error, setError] = useState("");
  const [loginAttempt]=useState(loginCounter);
  const lock = useRef(false);
  const preparedWorker = useRef(null);
  const recaptchaStarted = useRef(false);
  useEffect(() => () => preparedWorker.current?.terminate(), []);

  function preparePasswordWorker() {
    if (!preparedWorker.current) {
      try {
        const worker = createPasswordWorker();
        worker.onerror = () => {
          worker.terminate();
          if (preparedWorker.current === worker) preparedWorker.current = null;
        };
        preparedWorker.current = worker;
      } catch { /* The submission retries worker creation and reports failure. */ }
    }
  }
  const busy = resetBusy || Boolean(method);
  const passkeyBusy = method === "passkey";
  useActionProgress(Boolean(method), passkeyBusy
    ? "패스키 인증을 진행해 주세요."
    : "로그인 중입니다. 잠시만 기다려 주세요.");

  async function runLogin(method, authenticate) {
    if (lock.current) return;
    lock.current = true;
    let stage=method==="google.com"?"google":method==="github.com"?"github":method;
    setMethod(method);
    setError("");
    try {
      await authenticate(next => { stage=next; });
      // On success the session switches screens and unmounts this modal.
    } catch (error) {
      if (isAccountSuspended(error)) {
        lock.current = false;
        setMethod("");
        setError("계정 이용이 정지되었습니다. 아래 문의하기에서 해제를 요청하세요.");
        return;
      }
      lock.current = false;
      setMethod("");
      if (!["auth/popup-closed-by-user", "auth/cancelled-popup-request"].includes(error.code)) {
        setError(friendlyError(error,undefined,loginAttempt,stage));
      }
    }
  }

  function submit(e) {
    e.preventDefault();
    if (lock.current) return;
    const address = email.trim();
    if (!address || !password) return setError("이메일과 비밀번호를 입력하세요.");
    return runLogin("email", async setStage => {
      setStage("password");
      try {
        if (!recaptchaStarted.current) {
          recaptchaStarted.current = true;
          void initializeRecaptchaConfig(auth).catch(() => { recaptchaStarted.current = false; });
        }
        const worker = preparedWorker.current;
        preparedWorker.current = null;
        await checkPassword(functions, httpsCallable, address, password, worker);
      } catch (error) {
        setPassword("");
        throw error;
      }
      try {
        setStage("email");
        await signInWithEmailAndPassword(auth, address, password);
      } catch (error) {
        if (!["auth/user-not-found", "auth/invalid-credential"].includes(error.code)) throw error;
        setStage("signup");
        await createUserWithEmailAndPassword(auth, address, password);
      }
    });
  }

  function passkey() {
    return runLogin("passkey", setStage => {
      setPassword("");
      return loginWithKey(setStage);
    });
  }

  function oauth(provider) {
    return runLogin(provider.providerId, () => signInWithPopup(auth, provider));
  }

  async function requestPasswordReset() {
    if (lock.current) return;
    const resetEmail = window.prompt("비밀번호 재설정 메일을 받을 이메일 주소를 입력하세요.", email)?.trim();
    if (!resetEmail) return;
    lock.current = true;
    setResetBusy(true);
    setError("");
    try {
      await accountEmail("reset", resetEmail);
      setEmail(resetEmail);
      alert("등록된 주소라면 재설정 메일이 전송됩니다. 받은편지함과 스팸함을 확인해 주세요.");
    } catch (e) {
      setError(friendlyError(e,undefined,loginAttempt,"reset"));
    } finally {
      lock.current = false;
      setResetBusy(false);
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
        <p>처음 이용할 때는 계정 인증 후 가입 정보를 입력해 주세요. 이메일 로그인 전에 Google 비밀번호 유출 검사를 진행합니다.</p>
        <button type="button" disabled={busy} onClick={passkey} aria-busy={passkeyBusy}>
          {passkeyBusy ? "패스키 인증 중…" : "패스키로 로그인"}
        </button>
        <PasskeyHelp busy={busy} failed={error.includes('패스키')} />
        <small className="auth-help">기존 회원은 설정에서 등록한 패스키로 로그인할 수 있습니다.</small>
        <form onSubmit={submit} onFocus={preparePasswordWorker}>
          <label>
            이메일
            <input
              type="email"
              required
              disabled={busy}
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
              disabled={busy}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <div role="alert" className="error">{error}</div>}
          <button disabled={busy}>
            {method === "email" ? "확인 중…" : "이메일로 로그인 · 회원가입"}
          </button>
        </form>
        <button type="button" className="auth-link password-reset" disabled={busy} onClick={requestPasswordReset}>
          비밀번호 찾기 및 재설정
        </button>
        <ProviderButtons busy={busy} onProvider={oauth} mode="로그인" />
        {error?.includes("계정 이용이 정지") && (
          <Suspense fallback={<p role="status">문의 정보를 불러오는 중…</p>}>
            <SignupNotices contactOnly />
          </Suspense>
        )}
      </section>
    </main>
  );
}

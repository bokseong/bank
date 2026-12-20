import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { applyActionCode, checkActionCode, confirmPasswordReset, verifyPasswordResetCode } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { auth, functions } from "./firebase";
import { accountEmail } from "./app/accountEmail";
import { checkPassword } from "../public/password-defense.js";
import SchoolLogo from "./logo";
import "../css/style.css";
import "../css/account-action.css";

const params = new URLSearchParams(location.hash.slice(1));
// A second email opened in the same tab can change only the fragment.
window.addEventListener("hashchange", () => location.reload());
const mode = params.get("mode");
const code = params.get("oobCode");
const reset = mode === "resetPassword";
const home = "./";
const expiredCodes = new Set(["auth/expired-action-code", "auth/invalid-action-code",
  "auth/user-disabled", "auth/user-not-found"]);

function AccountAction() {
  const [state, setState] = useState("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const targetEmail = useRef("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    async function check() {
      if (!code || (!reset && mode !== "verifyEmail")) {
        setState("invalid");
        return;
      }
      try {
        if (reset) targetEmail.current = await verifyPasswordResetCode(auth, code);
        else if ((await checkActionCode(auth, code)).operation !== "VERIFY_EMAIL") {
          if (active) setState("invalid");
          return;
        }
        if (active) setState("ready");
      } catch (error) {
        if (active) setState(expiredCodes.has(error.code) ? "invalid" : "offline");
      }
    }
    void check();
    return () => { active = false; };
  }, [attempt]);

  async function submit(event) {
    event.preventDefault();
    if (lock.current || state !== "ready") return;
    const form = event.currentTarget;
    const password = reset ? form.elements.password.value : "";
    if (reset && password !== form.elements.confirmation.value) {
      setMessage("두 비밀번호가 일치하지 않습니다.");
      form.elements.confirmation.focus();
      return;
    }
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (reset) {
        await checkPassword(functions, httpsCallable, targetEmail.current, password);
        await confirmPasswordReset(auth, code, password);
      } else {
        await applyActionCode(auth, code);
      }
      form.reset();
      history.replaceState(null, "", location.pathname);
      setState("done");
    } catch (error) {
      if (expiredCodes.has(error.code)) setState("invalid");
      else if (["auth/weak-password", "auth/password-does-not-meet-requirements"].includes(error.code))
        setMessage("비밀번호가 계정의 보안 기준을 충족하지 않습니다. 더 길고 복잡한 비밀번호를 사용해 주세요.");
      else if (!error.code && error.message?.includes("유출")) setMessage(error.message);
      else setMessage("처리하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function resend(event) {
    event.preventDefault();
    if (lock.current) return;
    const email = event.currentTarget.elements.email.value.trim();
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      await accountEmail("reset", email);
      setState("requested");
    } catch {
      setMessage("메일을 요청하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const title = state === "invalid" ? "사용할 수 없는 링크" : reset ? "비밀번호 재설정" : "이메일 인증";
  return <main className="account-action"><article>
    <header><div className="mark"><SchoolLogo />복성페이</div><h1>{title}</h1></header>
    <section aria-label={title} aria-busy={busy || state === "checking"}>
      {state === "checking" && <p role="status">메일 링크를 확인하고 있습니다…</p>}
      {state === "offline" && <><p>링크를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.</p>
        <button onClick={() => { setState("checking"); setAttempt(n => n + 1); }}>다시 확인하기</button></>}
      {state === "ready" && <>
        <p>{reset ? "복성페이에 로그인할 때 사용할 새 비밀번호를 입력해 주세요." : "아래 버튼을 누르면 복성페이 가입에 사용한 이메일 주소가 인증됩니다."}</p>
        <form onSubmit={submit}>
          {reset && <>
            <label>새 비밀번호<input name="password" type="password" autoComplete="new-password" disabled={busy} required /></label>
            <label>새 비밀번호 확인<input name="confirmation" type="password" autoComplete="new-password" disabled={busy} required /></label>
          </>}
          {message && <div role="alert" className="error">{message}</div>}
          <button disabled={busy}>{busy ? "처리 중…" : reset ? "비밀번호 변경하기" : "이메일 인증 완료하기"}</button>
        </form></>}
      {state === "done" && <>
        <p role="status">{reset ? "비밀번호를 변경했습니다. 새 비밀번호로 로그인해 주세요." : "이메일 인증을 완료했습니다. 가입을 시작한 창이 열려 있다면 그 창에서 ‘인증 완료 확인’을 눌러 주세요."}</p>
        <a className="return-link" href={home}>{reset ? "복성페이 로그인" : "복성페이로 돌아가기"}</a></>}
      {state === "invalid" && <>
        <p>링크가 만료되었거나 이미 사용되었거나 주소가 올바르지 않습니다. {reset ? "새 재설정 메일을 요청해 주세요." : "가입을 시작한 창에서 인증 상태를 확인하거나 새 인증 메일을 요청해 주세요."}</p>
        {reset ? <form onSubmit={resend}>
          <label>가입한 이메일<input type="email" name="email" autoComplete="email" disabled={busy} required /></label>
          {message && <div role="alert" className="error">{message}</div>}
          <button disabled={busy}>{busy ? "요청 중…" : "새 재설정 메일 요청하기"}</button>
        </form> : <a className="return-link" href={home}>복성페이로 돌아가기</a>}</>}
      {state === "requested" && <><p role="status">등록된 주소라면 새 재설정 메일이 전송됩니다. 받은편지함과 스팸함을 확인해 주세요.</p><a className="return-link" href={home}>복성페이 로그인</a></>}
    </section>
  </article></main>;
}

createRoot(document.getElementById("root")).render(<AccountAction />);

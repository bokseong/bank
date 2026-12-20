import { accountEmail } from "../app/accountEmail";
import { useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import { auth } from "../firebase";

export function VerifyEmail({ user }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const running = useRef(false);
  const key = "verificationSent:" + user.uid;

  async function run(action) {
    if (running.current || auth.currentUser !== user) return;
    running.current = true;
    setBusy(true);
    try {
      await user.reload();
      if (auth.currentUser !== user) return;
      if (user.emailVerified) {
        await user.getIdToken(true);
        location.reload();
        return;
      }
      if (action === "check") {
        setMessage("아직 인증되지 않았습니다. 메일의 링크를 열고 다시 확인해 주세요.");
        return;
      }
      let remaining = 0;
      try { remaining = Number(sessionStorage.getItem(key)) - Date.now(); } catch {}
      if (!(remaining > 0 && remaining <= 60000)) {
        auth.languageCode = "ko";
        await accountEmail("verify");
        remaining = 60000;
        try { sessionStorage.setItem(key, String(Date.now() + remaining)); } catch {}
      }
      setSeconds(Math.ceil(remaining / 1000));
      setMessage("인증 메일을 보냈습니다. 메일이 보이지 않으면 스팸함도 확인해 주세요.");
    } catch (error) {
      setMessage(error.code === "functions/resource-exhausted"
        ? "요청이 많습니다. 잠시 후 다시 시도해 주세요."
        : "메일 발송 또는 인증 확인에 실패했습니다. 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => { void run("send"); }, [user]);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  return <main className="auth"><section className="auth-card">
    <h1>이메일 인증</h1>
    <p><strong style={{overflowWrap:"anywhere"}}>{user.email}</strong> 주소로 받은 링크를 열고 이 화면에서 인증을 확인해 주세요.</p>
    <p role="status">{busy ? "처리 중입니다…" : message}</p>
    <button disabled={busy} onClick={() => run("check")}>인증 완료 확인</button>
    <button disabled={busy || seconds > 0} onClick={() => run("send")}>
      인증 메일 다시 보내기{seconds > 0 ? " (" + seconds + "초)" : ""}
    </button>
    <button className="secondary" disabled={busy} onClick={() => signOut(auth)}>로그아웃하고 다른 계정 사용</button>
  </section></main>;
}

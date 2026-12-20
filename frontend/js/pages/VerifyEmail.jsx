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

  const deadline = useRef(0);
  function cooldown(ms) {
    deadline.current = Date.now() + ms;
    setSeconds(Math.ceil(ms / 1000));
    try { localStorage.setItem(key, String(deadline.current)); } catch {}
  }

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
      let until = deadline.current;
      try { until = Math.max(until, Number(localStorage.getItem(key)) || 0); } catch {}
      const remaining = until - Date.now();
      if (remaining > 0 && remaining <= 60000) {
        cooldown(remaining);
        setMessage("받은편지함과 스팸함을 확인해 주세요. 표시된 시간이 지나면 다시 보낼 수 있습니다.");
        return;
      }
      const {data} = await accountEmail("verify");
      if (data.retryAfterMs > 0) {
        cooldown(data.retryAfterMs);
        setMessage("최근에 인증 메일을 요청했습니다. 표시된 시간이 지나면 다시 보낼 수 있습니다.");
        return;
      }
      cooldown(60000);
      setMessage("인증 메일을 보냈습니다. 메일이 보이지 않으면 스팸함도 확인해 주세요.");
    } catch (error) {
      if (error.code === "functions/resource-exhausted") {
        cooldown(60000);
        setMessage("요청이 많습니다. 표시된 시간이 지나면 다시 시도해 주세요.");
      } else {
        setMessage("메일 발송 또는 인증 확인에 실패했습니다. 연결을 확인하고 다시 시도해 주세요.");
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => { void run("send"); }, [user]);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))), 1000);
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

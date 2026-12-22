import { useEffect, useRef, useState } from "react";

export function AppCheckNotice() {
  const dialog = useRef(null);
  const [notice, setNotice] = useState(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const show = event => {
      setNow(Date.now());
      setNotice(event.detail);
    };
    window.addEventListener("festival:app-check", show);
    return () => window.removeEventListener("festival:app-check", show);
  }, []);
  const remaining = Math.max(0, Math.ceil((notice?.until - now) / 1000));
  const counting = remaining > 0;
  useEffect(() => {
    if (notice && !dialog.current.open) dialog.current.showModal();
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [notice, counting]);
  if (!notice) return null;
  return <dialog ref={dialog} className="legal-modal" aria-labelledby="app-check-title" onClose={() => setNotice(null)}>
    <h2 id="app-check-title">앱 인증을 확인해 주세요</h2>
    <p>{notice.message}</p>
    {notice.until && <p><strong>{counting
      ? "예상 대기 시간 " + Math.floor(remaining/3600) + "시간 " + Math.floor(remaining/60)%60 + "분 " + remaining%60 + "초"
      : "안내된 대기 시간이 지났습니다."}</strong></p>}
    <p>요청은 자동으로 다시 전송되지 않습니다. 연결 상태와 마지막 처리 결과를 확인한 뒤 다시 시도하세요.</p>
    <p className="hint">문제가 계속되면 관리자에게 발생 시각과 오류 종류를 알려 주세요. 비밀번호와 인증 링크는 보내지 마세요.</p>
    <small>Firebase App Check{notice.status ? " · HTTP " + notice.status : ""}</small>
    <button type="button" onClick={() => dialog.current.close()}>확인하고 돌아가기</button>
  </dialog>;
}

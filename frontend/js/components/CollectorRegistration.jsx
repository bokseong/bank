import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { friendlyError } from "../domain";

export function CollectorRegistration() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setMessage("");
    try {
      const register = httpsCallable(functions, "registerCollectorDevice", {limitedUseAppCheckTokens: true});
      const {data} = await register({
        email: fields.get("email").trim(),
        deviceId: fields.get("deviceId").trim(),
        publicKeySpki: fields.get("publicKeySpki").trim(),
        allowedPackages: fields.get("packages").trim().split(/[\s,]+/).filter(Boolean),
      });
      setMessage("기기 " + data.deviceId + " 등록을 확인했습니다. 입금 확인 앱에서 다시 로그인해 주세요.");
      form.reset();
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel admin-settings" onSubmit={submit} aria-busy={busy}>
    <p className="hint">입금 확인 앱을 사용할 1급 관리자 또는 입금 확인 담당자의 계정을 입력하세요.</p>
    <label>담당 계정 이메일<input name="email" type="email" required maxLength={254} /></label>
    <p className="hint">입금 확인 앱에 표시된 기기 ID와 수집기 공개키를 복사해 붙여 넣으세요.</p>
    <label>기기 ID<input name="deviceId" autoCapitalize="none" spellCheck={false} required /></label>
    <label>수집기 공개키(등록용)<textarea name="publicKeySpki" rows={4} spellCheck={false} required /></label>
    <label>허용할 은행 앱 패키지명<textarea name="packages" rows={2} autoCapitalize="none" spellCheck={false} required /></label>
    <p className="hint">입금 알림을 보내는 은행 앱의 패키지명을 입력하세요. 여러 개는 쉼표나 줄바꿈으로 구분하세요.</p>
    <button type="submit" disabled={busy}>{busy ? "등록 중…" : "수집기 등록"}</button>
    {message && <p className="notice" role="status">{message}</p>}
  </form>;
}

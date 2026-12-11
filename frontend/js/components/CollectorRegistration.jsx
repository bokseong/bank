import { roles } from "../app/shared";
import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { friendlyError } from "../domain";

const bankApps = [
  ["토스", "viva.republica.toss"],
  ["NH올원뱅크", "com.nonghyup.nhallonebank"],
  ["카카오뱅크", "com.kakaobank.channel"],
];

function collectorError(error) {
  if (["appCheck/initial-throttle", "appCheck/throttled"].includes(error?.code)) {
    const time = error.customData?.time;
    const remaining = time ? " 남은 시간 " + time.replace(/(\d+)d:/, "$1일 ").replace(/(\d+)h:/, "$1시간 ")
      .replace(/(\d+)m:/, "$1분 ").replace(/(\d+)s/, "$1초") : "";
    return "App Check 인증이 일시적으로 제한됐습니다. 제한이 풀린 후 다시 시도하세요." + remaining;
  }
  return friendlyError(error);
}

export function CollectorRegistration() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [accounts, setAccounts] = useState([]);
  const [selectedUid, setSelectedUid] = useState("");
  const [selectedPackages, setSelectedPackages] = useState([]);
  const [manualEntry, setManualEntry] = useState(false);
  const allSelected = selectedPackages.length === bankApps.length;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    setAccounts([]);
    setSelectedUid("");
    setMessage("");
    httpsCallable(functions, "listCollectorAccounts")()
      .then(({data}) => { if (active) setAccounts(data.accounts); })
      .catch(error => { if (active) setLoadError(collectorError(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refresh]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const account = accounts.find(item => item.uid === selectedUid);
    if (!account || loading) return;
    const deviceId = fields.get("deviceId").trim().replace(/^기기\s*ID\s*[:：]\s*/i, "");
    const publicKeySpki = fields.get("publicKeySpki").trim()
      .replace(/^수집기\s*공개키\s*\(등록용\)\s*[:：]\s*/, "").replace(/\s/g, "");
    const extraPackages = (fields.get("packages") || "").split(/[\s,]+/).filter(Boolean);
    const allowedPackages = [...new Set([...selectedPackages, ...extraPackages])];
    if (!allowedPackages.length) {
      setMessage("입금 알림을 받을 은행 앱을 하나 이상 선택하거나 패키지명을 입력하세요.");
      return;
    }
    if (allowedPackages.length > 32 || extraPackages.some(id =>
      id.length > 160 || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(id))) {
      setMessage("토스·NH올원뱅크·카카오뱅크는 위에서 선택하세요. 다른 앱은 패키지명만 입력하세요. 최대 32개까지 등록할 수 있습니다.");
      return;
    }
    if (!/^[0-9a-f]{1,16}$/i.test(deviceId)) {
      setMessage("입금 확인 앱에 표시된 기기 ID를 확인하세요.");
      return;
    }
    if (publicKeySpki.length < 120 || publicKeySpki.length > 4096 ||
        publicKeySpki.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(publicKeySpki)) {
      setMessage("입금 확인 앱의 수집기 공개키(등록용)를 끝까지 복사해 주세요.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const register = httpsCallable(functions, "registerCollectorDevice", {limitedUseAppCheckTokens: true});
      const {data} = await register({
        uid: account.uid,
        email: account.email,
        deviceId,
        publicKeySpki,
        allowedPackages,
      });
      setMessage("기기 " + data.deviceId + " 등록을 확인했습니다. 입금 확인 앱에서 다시 로그인해 주세요.");
      setSelectedUid("");
      setSelectedPackages([]);
      setManualEntry(false);
      form.reset();
    } catch (error) {
      setMessage(collectorError(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel admin-settings collector-registration" onSubmit={submit} aria-busy={busy}>
    <label htmlFor="collector-account">담당 계정</label>
    <select id="collector-account" name="uid" required disabled={loading || busy || !accounts.length}
      value={selectedUid} onChange={event => setSelectedUid(event.target.value)}>
        <option value="" disabled>{loading ? "계정 조회 중…" : "담당 계정을 선택하세요"}</option>
        {accounts.map(account => <option key={account.uid} value={account.uid}>
          {account.name} · {roles[account.role]} · {account.email}
        </option>)}
    </select>
    {loadError && <p className="notice" role="alert">{loadError}</p>}
    {!loading && !loadError && !accounts.length &&
      <p className="hint">등록 가능한 1급 관리자 또는 입금 확인 담당자 계정이 없습니다.</p>}
    <button type="button" className="secondary" disabled={busy || loading} onClick={() => setRefresh(value => value + 1)}>
      계정 목록 새로고침
    </button>
    <p className="hint">입금 확인 앱에 표시된 기기 ID와 수집기 공개키를 복사해 붙여 넣으세요.</p>
    <label>기기 ID<input name="deviceId" autoCapitalize="none" spellCheck={false} required /></label>
    <label>수집기 공개키(등록용)<textarea name="publicKeySpki" rows={4} autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label>
    <fieldset className="collector-banks" disabled={busy}>
      <legend>허용할 은행 앱</legend>
      <p className="hint">입금 확인용 휴대폰에서 입금 알림을 받는 앱을 선택하세요.</p>
      <label className="collector-all">
        <input type="checkbox" checked={allSelected}
          ref={element => { if (element) element.indeterminate = selectedPackages.length > 0 && !allSelected; }}
          onChange={event => setSelectedPackages(event.target.checked ? bankApps.map(([, id]) => id) : [])} />
        모두
      </label>
      {bankApps.map(([name, id]) => (
        <label key={id}>
          <input type="checkbox" checked={selectedPackages.includes(id)}
            onChange={event => setSelectedPackages(event.target.checked
              ? [...selectedPackages, id]
              : selectedPackages.filter(value => value !== id))} />
          {name}
        </label>
      ))}
    </fieldset>
    <details open={manualEntry} onToggle={event => setManualEntry(event.currentTarget.open)}>
      <summary>다른 은행 앱 직접 추가</summary>
      <label>패키지명<textarea name="packages" disabled={!manualEntry} rows={2} autoCapitalize="none" spellCheck={false} /></label>
      <p className="hint">여러 개는 쉼표나 줄바꿈으로 구분하세요.</p>
    </details>
    <button type="submit" disabled={busy || loading || !selectedUid}>{busy ? "등록 중…" : "수집기 등록"}</button>
    {message && <p className="notice" role="status">{message}</p>}
  </form>;
}

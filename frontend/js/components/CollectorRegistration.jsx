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

export function CollectorRegistration() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [accounts, setAccounts] = useState([]);
  const [selectedUid, setSelectedUid] = useState("");
  const [selectedPackages, setSelectedPackages] = useState([]);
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
      .catch(error => { if (active) setLoadError(friendlyError(error)); })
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
    const extraPackages = fields.get("packages").trim().split(/[\s,]+/).filter(Boolean);
    const allowedPackages = [...new Set([...selectedPackages, ...extraPackages])];
    if (!allowedPackages.length) {
      setMessage("입금 알림을 받을 은행 앱을 하나 이상 선택하거나 패키지명을 입력하세요.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const register = httpsCallable(functions, "registerCollectorDevice", {limitedUseAppCheckTokens: true});
      const {data} = await register({
        uid: account.uid,
        email: account.email,
        deviceId: fields.get("deviceId").trim(),
        publicKeySpki: fields.get("publicKeySpki").trim(),
        allowedPackages,
      });
      setMessage("기기 " + data.deviceId + " 등록을 확인했습니다. 입금 확인 앱에서 다시 로그인해 주세요.");
      setSelectedUid("");
      setSelectedPackages([]);
      form.reset();
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel admin-settings" onSubmit={submit} aria-busy={busy}>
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
    <label>수집기 공개키(등록용)<textarea name="publicKeySpki" rows={4} spellCheck={false} required /></label>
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
    <details>
      <summary>다른 은행 앱 직접 추가</summary>
      <label>패키지명<textarea name="packages" rows={2} autoCapitalize="none" spellCheck={false} /></label>
      <p className="hint">여러 개는 쉼표나 줄바꿈으로 구분하세요.</p>
    </details>
    <button type="submit" disabled={busy || loading || !selectedUid}>{busy ? "등록 중…" : "수집기 등록"}</button>
    {message && <p className="notice" role="status">{message}</p>}
  </form>;
}

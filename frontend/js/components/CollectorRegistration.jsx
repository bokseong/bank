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

const rejectionHelp = new Map([
  ['passkey_session_invalid','로그인 만료 · 앱에서 로그아웃한 뒤 다시 로그인하세요.'],
  ['account_ineligible','계정 권한 확인 · 담당 계정의 등급과 활성 상태를 확인하세요.'],
  ['device_ineligible','기기 등록 확인 · 등록 상태와 담당 계정을 확인하세요.'],
  ['signature_invalid','서명 확인 실패 · 등록된 기기 정보를 확인하세요.'],
]);

function CollectorDevices({revision,config}) {
  const [resuming,setResuming]=useState(false);
  const [notice,setNotice]=useState("");
  async function resume() {
    if(!window.confirm("은행 앱의 알림 수신을 확인했나요? 수집기 장애로 인한 중지를 해제합니다. 운영 설정에서 끈 항목은 그대로 유지됩니다."))return;
    setResuming(true);
    try {
      await httpsCallable(functions,"saveOperationalConfig",{limitedUseAppCheckTokens:true})({resumeCollectors:true});
      setNotice("수집기 연결 문제로 인한 접수 중지를 해제했습니다.");
    } catch(e){reload(v=>v+1);window.alert(friendlyError(e));}
    finally{setResuming(false);}
  }
  const [devices,setDevices]=useState();
  const [error,setError]=useState("");
  const [refresh,reload]=useState(0);
  useEffect(()=>{
    let active=true,loading=false;
    async function update(){
      if(document.hidden || loading)return;
      loading=true;
      try {
        const {data}=await httpsCallable(functions,"listCollectorAccounts")({devicesOnly:true});
        if(active){setDevices(data.devices);setError("");}
      } catch(e){if(active)setError(friendlyError(e));}
      finally{loading=false;}
    }
    void update();
    const timer=setInterval(update,30000);
    document.addEventListener("visibilitychange",update);
    return ()=>{active=false;clearInterval(timer);document.removeEventListener("visibilitychange",update);};
  },[revision,refresh]);
  const ready=!error && devices?.some(d=>d.status==="online" && d.sync!=="pending" && d.packages.length);
  const enabled=!config.festivalEnded && config.systemOpen!==false && config.topupEnabled!==false && config.autoTopupEnabled===true && config.newTopupsEnabled!==false;
  const when=at=>at?new Date(at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):"기록 없음";
  const labels={online:"연결됨",waiting:"첫 신호 대기",offline:"연결 끊김",inactive:"비활성"};
  return <section className="panel admin-settings">
    <div className="deposit-review-heading"><h2>등록 기기 {devices?.length ?? "–"}대</h2>
      <button className="secondary" type="button" onClick={()=>reload(v=>v+1)}>새로고침</button></div>
    <p className="hint">등록 후 5분간 첫 신호가 없거나 연결 후 3분간 신호가 끊기면 알려 드립니다. 실제 입금 알림 수신은 은행 앱에서도 확인하세요.</p>
    {config.collectorPaused ? <>
      <p className="error" role="status">{ready ? "수집기 연결 복구됨 · 신규 자동 충전 접수 재개 대기" : "수집기 연결 문제로 신규 자동 충전 접수가 중지됐습니다."}</p>
      <p className="hint">자동 충전 스위치를 켜도 접수는 자동으로 재개되지 않습니다. {ready
        ? "수집기 휴대폰에서 은행 앱의 입금 알림이 정상적으로 오는지 확인한 뒤 아래 버튼을 누르세요."
        : "기기 연결과 은행 앱 설정을 확인한 뒤 새로고침하세요."}</p>
      <button type="button" disabled={resuming || !ready} onClick={resume}>
        {resuming ? "처리 중…" : enabled ? "은행 알림 확인 후 신규 자동 충전 접수 재개" : "수집기 장애로 인한 중지만 해제"}
      </button>
    </> : notice && <p role="status" className="notice">{notice}</p>}
    {(config.collectorPaused || notice) && !enabled && <p className="hint">신규 접수를 받으려면 <a href="#settings">운영 설정</a>에서 사이트 운영, 충전, 자동 충전, 신규 접수도 모두 켜야 합니다.</p>}
    {error?<p className="error">{error}</p>:!devices?<p>확인 중…</p>:!devices.length?<p>등록한 기기가 없습니다.</p>:
      <div className="deposit-order-list">{devices.map(d=><article className="deposit-order" key={d.id}>
        <div style={{overflowWrap:"anywhere"}}>
          <strong className={d.status==="offline"?"error":""}>{labels[d.status]} · {d.id}</strong>
          <span>{d.email}</span>
          <small>{d.packages.map(name=>bankApps.find(([,id])=>id===name)?.[0] || name).join(", ")}</small>
          <small>알림 접근 · {d.status==="online"?"수집 서비스 연결됨":"확인 필요"}</small>
          <small>은행 앱 설정 · {d.sync==="synced"?"동기화 완료":d.sync==="pending"?"동기화 대기":"확인 불가 · v1.3.4 이상 필요"}</small>
          {rejectionHelp.has(d.lastRejectReason) && <div className="error">
            <strong>{rejectionHelp.get(d.lastRejectReason)}</strong>
            <small style={{display:"block",marginTop:6}}>거절 {d.rejectCount}회 · 마지막 {when(d.lastRejectedAt)}</small>
          </div>}
          <small>마지막 연결 · {when(d.lastHeartbeatAt)}</small>
          <small>입금 알림 수신 · {when(d.lastNotificationAt)}</small>
        </div>
      </article>)}</div>}
  </section>;
}

export function CollectorRegistration({config={}}) {
  const [revision,setRevision]=useState(0);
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
      setRevision(v=>v+1);
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return <><CollectorDevices revision={revision} config={config} /><form className="panel admin-settings collector-registration" onSubmit={submit} aria-busy={busy}>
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
  </form></>;
}

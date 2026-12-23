import {BulkManagers} from "../components/BulkManagers";
import {ServiceHealth} from "../components/ServiceHealth";
import "../../css/admin.css";
import { BoothSearch, boothLabel, LocationSearch, locationOptions } from "../components/BoothSearch";
import { adminViews, currentView, navigateBackFromAdmin } from "../app/adminNavigation";
import { AppreciationManager } from "../components/AppreciationManager";
import { DonationRewards, DonationFund } from "../components/DonationRewards";
import { reports, accessDescription } from "../app/record-csv";
import { RecordDownload } from "../components/RecordDownload";
import { useActionProgress } from "../app/useActionProgress";
import { BannerManager } from "../components/BannerManager";
import { collection, getCountFromServer, getDocs, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { runAccessChange } from "../app/accessChanges";
import { base, displayRole, isAdmin1, isProtectedAccount, normalizeRole, roles } from "../app/shared";
import { USER_QUERY_LIMIT, userSearchConstraints, useUserQuery } from "../app/useUserList";
import { CollectorRegistration } from "../components/CollectorRegistration";
import { HistoryList } from "../components/HistoryList";
import { friendlyError, validAmount, won } from "../domain";
import { functions } from "../firebase";
import { db } from "../firestoreClient";

const ErrorAdmin=lazy(()=>import("../components/ErrorAdmin"));
const auditCategories = { access: "접속 기록", operations: "운영 설정", transactions: "거래", reservations: "예약" };
function formatAuditValue(value) {
  if (Array.isArray(value)) return value.map(item => typeof item === "object" ? JSON.stringify(item) : String(item)).join(", ") || "없음";
  return String(value ?? "—");
}
const auditActions = { web_access: "회원 접속", create: "생성", update: "변경", delete: "삭제", audit_read: "관리자 로그 열람" };

const exportStates = {challenge:"인증 대기",loading:"조회 중",ready:"미리보기 준비",empty:"해당 기록 없음",download_requested:"다운로드 요청 완료",failed:"실패",cancelled:"취소",expired:"만료"};
function ActivityLogPanel() {
  const [category, setCategory] = useState("operations");
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    setRows(null);
    try {
      const result = await httpsCallable(functions, "listActivityLogs")({ category });
      setRows(result.data.rows);
    } catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <section className="panel">
    <h2>감사 로그</h2>
    <label>기록 종류<select value={category} disabled={busy} onChange={e => {
      setCategory(e.target.value); setRows(null); setError("");
    }}>{Object.entries(auditCategories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    {category==='access' && <p className="hint">인증한 회원이 웹·PWA 화면을 열 때마다 기록합니다. 새로고침과 같은 회원의 재접속도 포함하므로 고유 이용자 수와 다릅니다.</p>}
    <button type="button" disabled={busy} onClick={load}>{busy ? "조회 중…" : "최근 50건 조회"}</button>
    {error && <p role="alert">{error}</p>}
    {rows?.length === 0 && <p>해당 기록이 없습니다.</p>}
    {rows?.map(row => row.action==='web_access' ?
      <p key={row.id}>{new Date(row.at).toLocaleString("ko-KR", {timeZone:"Asia/Seoul"})} KST<br/>{accessDescription(row)}</p>
      : <details key={row.id}>
      <summary>{new Date(row.atKst || row.at).toLocaleString("ko-KR", { timeZone:"Asia/Seoul" })} KST · {auditActions[row.action] || row.action} · {auditCategories[row.collection] || row.collection}</summary>
      {(row.actorName || row.actorUid) && <p>처리자 · {row.actorName || "이름 미확인"}{row.actorUid && <> · UID {row.actorUid}</>}</p>}
      {row.userUid && row.userUid !== row.actorUid && <p>대상 사용자 · {row.userName || "이름 미확인"} · UID {row.userUid}</p>}
      {row.report && <p>CSV · {reports[row.report]?.[0] || row.report} · {exportStates[row.status] || row.status} · {row.count}건<br/>
        {row.from || "처음"} ~ {row.to || "조회 시점"} · {row.studentId || "전체 회원"} · {row.boothId || "전체 부스"} · {row.minimal?"최소화":"상세"}<br/>작업 ID {row.id}</p>}
      {row.documentPath && <p>문서 경로 · <code>{row.documentPath}</code></p>}
      {row.fields?.length > 0 && <p>변경 항목 · {row.fields.join(", ")}</p>}
      {Object.keys({...row.before, ...row.after}).map(field =>
        <div key={field}>{field} · {formatAuditValue(row.before?.[field])} → {formatAuditValue(row.after?.[field])}</div>)}
    </details>)}
  </section>;
}

export function StudentCouncilSummary() {
  const [summary, setSummary] = useState(null), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true); setError("");
    try { setSummary((await httpsCallable(functions, "getStudentCouncilSummary")()).data); }
    catch (e) { setError(friendlyError(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  return <section className="panel">
    <div className="section-heading"><div><h2>학생회 예약 결제 정산</h2><p className="hint">학생회 부스 예약 시스템을 통해 학생회 계정에 적립된 포인트입니다.</p></div><button className="secondary" type="button" onClick={load} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "새로고침"}</button></div>
    {error ? <p className="error">{error}</p> : <div className="stats">
      <article><span>누적 예약 결제</span><strong>{summary ? won(summary.reservationPaymentTotal) : "-"}</strong></article>
      <article><span>현재 학생회 보유</span><strong>{summary ? won(summary.studentCouncilBalance) : "-"}</strong></article>
      <article><span>결제 건수</span><strong>{summary ? `${summary.reservationPaymentCount}건` : "-"}</strong></article>
    </div>}
    {summary && !summary.merchantReady && <p className="hint">아직 예약 결제가 없어 학생회 예약 계정이 만들어지지 않았습니다.</p>}
  </section>;
}

const issueLabels = {
  balance:"사용자 잔액 불일치", merchant:"부스 매출·정산 잔액 불일치", missing:"계정 없는 잔액",
  invalid:"원장 형식 오류", payment:"주문·결제 불일치", refund:"환불·취소 불일치",
  topup:"충전·입금 불일치", correction:"충전 정정 불일치", review:"입금 검토 필요", delayedRefund:"환불 지연",
  callback:"예약 결제 반영 지연", scan:"점검 실행 실패"
};
function useAdminTask() {
  const lock=useRef(false);
  const [pending,setPending]=useState(false);
  useActionProgress(pending,"관리 작업을 처리하고 있어요");
  return task=>runAccessChange(lock,setPending,task);
}

export function PaymentRecoveryAdmin() {
  const runTask=useAdminTask();
  const [health,setHealth]=useState();
  const [services,setServices]=useState(null);
  useEffect(()=>{
    let active=true;
    httpsCallable(functions,"listPaymentRecovery")({summaryOnly:true})
      .then(({data})=>{if(active){setHealth(data.health ?? null);setServices(data.serviceHealth ?? null);}})
      .catch(error=>{if(active) setMessage(friendlyError(error));});
    return ()=>{active=false;};
  },[]);
  const [rows, setRows] = useState([]), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function refreshHealth(){
    setBusy(true);setMessage("");
    try {
      const {data}=await httpsCallable(functions,"listPaymentRecovery")({summaryOnly:true});
      setServices(data.serviceHealth ?? null);
    } catch(error){ setMessage(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function inspect(){
    setBusy(true);setMessage("");setHealth(null);
    try {
      const result=await httpsCallable(functions,"listPaymentRecovery")({scanNow:true});
      if(!result.data.health || !result.data.scannedNow) throw new Error("서버 업데이트가 필요합니다.");
      setHealth(result.data.health);
      setMessage("정산 대조를 완료했습니다. 잔액은 변경하지 않았습니다.");
    } catch(error){setMessage(friendlyError(error));}
    finally{setBusy(false);}
  }
  async function load() {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "listPaymentRecovery")();
      setRows(result.data.rows);
      setHealth(result.data.health ?? null);
      setMessage("");
    } catch (error) { setMessage(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function retry(row) {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "retryPaymentRecovery", { limitedUseAppCheckTokens: true })({ kind: row.kind, id: row.id });
      await load();
      setMessage(`처리 결과: ${result.data.status}`);
    } catch (error) { setMessage(friendlyError(error)); setBusy(false); }
  }
  const labels = { refund: "예약 환불 처리 중", reservation: "예약 결제 알림 실패", audit: "최근 결제 로그 누락" };
  return <section className="panel"><h2>결제 처리 확인</h2>
    <ServiceHealth services={services} busy={busy} refresh={()=>runTask(refreshHealth)} />
    <h3>정산 불일치 검사</h3>
    <p className="hint">변경이 있으면 10분 주기로 대조합니다. 아래 버튼으로 최근 점검 결과를 불러올 수 있습니다.</p>
    <button type="button" onClick={()=>runTask(inspect)} disabled={busy}>정산 불일치 지금 검사</button>
    <p className="hint">전체 계정 잔액과 원장, 주문, 입금, 환불을 대조합니다. 전체 자료를 읽으므로 처리 시간이 걸릴 수 있습니다.</p>
    {health?.followUp && <p className="notice">처리 중인 거래가 있습니다. 완료 후 다시 검사하세요.</p>}
    {health===null && !busy && <p>아직 점검 결과가 없습니다.</p>}
    {health && <>
      {health.mode==='incremental' && <p className="hint">잔액·원장 전체와 최근 거래 연결을 대조했습니다. 마지막 전체 검사 {new Date(health.fullAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</p>}
      <p>최근 점검 {new Date(health.checkedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}
        {health.accounts!=null && <> · 계정 {health.accounts}개 · 거래 {health.transactions}건</>}</p>
      {Object.keys(health.counts).length ? <div role="alert" className="notice">
        {Object.entries(health.counts).map(([key,count])=><p key={key}>{issueLabels[key] || key} {count}건</p>)}
        {health.examples.length>0 && <p style={{overflowWrap:"anywhere"}}>관련 거래 ID {health.examples.join(", ")}</p>}
        <p>입금 검토와 거래 내역을 확인하세요. 점검으로 포인트가 변경되지는 않습니다.</p>
      </div> : <p>점검 시점에 발견된 이상이 없습니다.</p>}
    </>}
    <p>처리 중인 예약 환불, 실패한 결제 알림과 최근 거래 100건의 로그 누락을 확인합니다.</p>
    <button type="button" className="secondary" disabled={busy} onClick={load}>상태 확인</button>
    {rows.map(row => <div className="external-merchant-row" key={row.kind + row.id}><div><b>{labels[row.kind]}</b><small>{row.id}</small>{row.at > 0 && <small>{new Date(row.atKst || row.at).toLocaleString("ko-KR", { timeZone:"Asia/Seoul" })}</small>}{row.error && <small>{row.error}</small>}</div><button type="button" disabled={busy} onClick={() => runTask(()=>retry(row))}>다시 처리</button></div>)}
    {message && <p role="status">{message}</p>}
  </section>;
}

// 승인·반려 전에 확인을 받고, 결과 문구를 돌려준다. 확인을 취소하면 null을 던진다.
async function reviewProfileChange(item, approve) {
  if (!window.confirm(`${item.currentName} (${item.currentStudentId})의 정보를 ${item.requestedName} (${item.requestedStudentId})로 ${approve ? "승인" : "반려"}합니까?`)) throw null;
  const result = await httpsCallable(functions, "reviewProfileChangeRequest", { limitedUseAppCheckTokens: true })({ uid: item.uid, approve });
  const state = result.data?.state;
  return state === "approved" ? "정보 수정 요청을 승인했습니다." : state === "rejected" && result.data?.reason === "student_id_taken" ? "요청 학번이 이미 사용 중이어서 반려했습니다." : "정보 수정 요청을 반려했습니다.";
}

export function ProfileChangeRequestAdmin() {
  const runTask=useAdminTask();
  const [requests, setRequests] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const load = async () => {
    setBusy(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "listProfileChangeRequests")();
      setRequests(result.data?.requests || []);
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, []);
  async function review(item, approve) {
    setBusy(true);
    setMsg("");
    try {
      setMsg(await reviewProfileChange(item, approve));
      await load();
    } catch (error) {
      if (error) setMsg(friendlyError(error));
      setBusy(false);
    }
  }
  return <section className="panel profile-change-admin">
    <div className="section-heading"><div><h2>이름·학번 수정 요청</h2><p className="hint">승인 시 학번 중복을 다시 검사한 뒤 계정 정보에 반영합니다.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>새로고침</button></div>
    {!requests.length && !busy && <p className="empty">처리 대기 중인 정보 수정 요청이 없습니다.</p>}
    <div className="list">{requests.map((item) => <article className="external-merchant-row" key={item.id}><div><b>{item.currentName} · {item.currentStudentId}</b><small>변경 요청: {item.requestedName} · {item.requestedStudentId}</small><small>요청 시각: {item.requestedAt ? new Date(item.requestedAt).toLocaleString("ko-KR") : "확인 중"}</small></div><div><button disabled={busy} onClick={() => runTask(()=>review(item, true))}>승인</button><button className="danger" disabled={busy} onClick={() => runTask(()=>review(item, false))}>반려</button></div></article>)}</div>
    {busy && <p className="hint">요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

// 부스 대표·정산 대기 계정은 수가 적어 이 등급들만 읽는다.
const BOOTH_ROLES = ["booth_rep", "class_rep", "shop", "booth"];

// 담당자 지정 화면 안에서 학번·이름으로 찾아 바로 부스 대표로 바꾼다.
function AddBoothRep({ changeRole, onAdded }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const found = useUserQuery(() => setError("계정을 찾을 수 없습니다."));
  useActionProgress(found.loading, "회원 정보를 찾고 있어요");
  async function search(e) {
    e.preventDefault();
    const constraints = userSearchConstraints(text);
    setError("");
    if (!constraints) return setError("학번이나 이름을 입력하세요.");
    await found.run(constraints, USER_QUERY_LIMIT);
  }
  async function promote(u) {
    const changes = await changeRole(u, "booth_rep");
    if (changes) { found.applyChanges(changes); onAdded(); }
  }
  return <div className="adm-add-rep">
    <h3>부스 대표 추가</h3>
    <form className="adm-search" onSubmit={search}>
      <input type="search" aria-label="학번이나 이름" value={text} onChange={e => setText(e.target.value)} placeholder="학번이나 이름" />
      <button type="submit" disabled={found.loading}>{found.loading ? "찾는 중…" : "찾기"}</button>
    </form>
    {error && <p className="error">{error}</p>}
    {found.loaded && !found.users.length && <p className="hint">찾는 계정이 없어요.</p>}
    <ul className="adm-acc-list">{found.users.map(u => {
      const role = normalizeRole(u.role);
      const ready = role === "booth_rep";
      const blocked = displayRole(u) !== "member" && !ready;
      return <li key={u.id}><div className="adm-acc__head">
        <span><b>{u.name || "-"}</b><small>{u.studentId || "학번 없음"} · {roles[displayRole(u)] || u.role}{u.status === "suspended" ? " · 정지" : ""}</small></span>
        {ready ? <span className="account-status active">부스 대표</span>
          : <button type="button" className="adm-promote" disabled={blocked || u.status === "suspended"} onClick={() => promote(u)}>부스 대표로</button>}
      </div>{blocked && <small className="hint">{displayRole(u) === "teacher" ? "교사는 다른 등급으로 변경할 수 없습니다." : "관리자·정산 계정은 '계정과 등급'에서 바꿔 주세요."}</small>}</li>;
    })}</ul>
  </div>;
}

function FestivalBoothManagers({ users, refreshUser, changeRole }) {
  const runTask=useAdminTask();
  const [booths, setBooths] = useState([]), [selection, setSelection] = useState({}), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [rooms, setRooms] = useState([]);
  const [category, setCategory] = useState("unplaced"), [filterText, setFilterText] = useState(""), [editing, setEditing] = useState("");
  async function load() {
    setBusy(true);
    try {
      const [result, response] = await Promise.all([
        httpsCallable(functions, "listManagedFestivalBooths")(),
        fetch(`${import.meta.env.BASE_URL}festival/maps/rooms.json`)
      ]);
      if (!response.ok) throw new Error("지도 위치를 불러올 수 없습니다.");
      setRooms(await response.json());
      setBooths(result.data.booths || []);
    }
    catch (error) { setMessage(friendlyError(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  function change(boothId, uid, assigned, room = null) {
    return runTask(async()=>{
      setBusy(true); setMessage("");
      const bulk=Array.isArray(uid);
      try {
        const payload=bulk ? { boothId, uids:uid, assigned } :
          { boothId, uid, assigned, location: room && { roomId: room.id, floor: room.floor, name: room.name } };
        const {data}=await httpsCallable(functions, "setFestivalBoothManager", { limitedUseAppCheckTokens: true })(payload);
        if (!bulk) setSelection(items => ({ ...items, [uid]: "" }));
        setEditing("");
        if (room || data?.boothId!==boothId || !Array.isArray(data.managerUids)) await load();
        else setBooths(list=>list.map(b=>b.id===boothId ? {...b, managerUids:data.managerUids} : b));
        setMessage((bulk ? uid.length+"명 · " : "")+(assigned ? "담당 부스를 지정했습니다." : "담당 부스를 해제했습니다."));
        return true;
      } catch (error) {
        setMessage(friendlyError(error));
        if (error.code==="functions/failed-precondition") await load();
        return false;
      } finally { setBusy(false); }
    });
  }
  async function linkMerchant(uid, boothId) {
    if (!boothId || !window.confirm('기존 상점의 잔액과 거래 기록을 선택한 부스에 연결할까요?')) return;
    setBusy(true);
    try {
      await httpsCallable(functions,'festivalDesk')({action:'linkMerchant',uid,boothId});
      await refreshUser(uid);
      await load();
      setMessage('기존 상점 정산 계정을 연결했습니다.');
    } catch (error) {setMessage(friendlyError(error));}
    finally {setBusy(false);}
  }
  const places = locationOptions(rooms.filter(room => room.kind !== "etc" ||
    booths.some(b => b.floor === room.floor && b.roomId === room.id)), booths)
    .filter(item => item.booth?.id !== "council-donate");
  const eligible = users.filter(user => user.status === "active" && normalizeRole(user.role) === "booth_rep");
  const merchants = users.filter(u => !u.systemMerchant && normalizeRole(u.role) === "shop");
  function location(booth) {
    if (booth.id === 'council-donate') return '전용 기부 부스';
    if (!booth.floor) return booth.name+' · 장소 미정';
    const room = rooms.find(item => item.id === booth.roomId && item.floor === booth.floor);
    return `${booth.floor}층 · ${room?.name || booth.roomId} · ${booth.name}`;
  }
  // 담당 부스가 있는 교실 학년(g1~g3) 또는 특수실(special)로 나눈다.
  function groupsOf(user) {
    const mine = booths.filter(booth => booth.managerUids?.includes(user.id));
    if (!mine.length) return ["unplaced"];
    return [...new Set(mine.map(booth => {
      const room = rooms.find(item => item.id === booth.roomId && item.floor === booth.floor);
      return room?.kind === "class" ? `g${Number(room.id.slice(1).split("-")[0])}` : "special";
    }))];
  }
  const categories = [["unplaced", "장소 미지정"], ["g1", "1학년"], ["g2", "2학년"], ["g3", "3학년"], ["special", "특수실"], ["merchant", "정산 연결 대기"]]
    .map(([key, label]) => [key, label, key === "merchant" ? merchants.length : eligible.filter(u => groupsOf(u).includes(key)).length]);
  const keyword = filterText.trim();
  const match = u => !keyword || `${u.name || ""} ${u.studentId || ""}`.includes(keyword);
  const shownReps = category === "merchant" ? [] : eligible.filter(u => groupsOf(u).includes(category) && match(u));
  const shownMerchants = category === "merchant" ? merchants.filter(match) : [];
  function added() {
    setCategory("unplaced");
  }
  return <section className="panel adm-booths">
    <AddBoothRep changeRole={changeRole} onAdded={added} />
    <BulkManagers booths={booths} users={eligible} busy={busy} submit={change}/>
    <h3 className="adm-booths__title">부스 대표 {eligible.length}명</h3>
    <div className="adm-chips" role="group" aria-label="구분으로 보기">
      {categories.map(([key, label, count]) => <button key={key} type="button" className={`plain adm-chip ${category === key ? "is-on" : ""}`} aria-pressed={category === key} onClick={() => setCategory(key)}>{label} {count}</button>)}
    </div>
    <input className="adm-filter" type="search" aria-label="이 구분에서 이름·학번 거르기" value={filterText} onChange={e => setFilterText(e.target.value)} placeholder="이 구분에서 이름·학번 거르기" />
    {message && <p className="notice" role="status">{message}</p>}
    {category !== "merchant" && !shownReps.length && <p className="empty">{keyword ? "찾는 부스 대표가 없어요." : category === "unplaced" ? "장소를 정하지 않은 부스 대표가 없어요." : "이 구분에 지정된 부스 대표가 없어요."}</p>}
    {category === "merchant" && !shownMerchants.length && <p className="empty">정산을 연결할 기존 상점 계정이 없어요.</p>}
    {shownMerchants.map(u => <article className="booth-assignment" key={u.id}>
      <label>{u.name} · 기존 상점 정산 연결<select disabled={busy} value={selection[u.id] || ''} onChange={e => setSelection({ ...selection, [u.id]: e.target.value })}>
        <option value="">원래 부스를 선택하세요</option>{booths.map(b => <option key={b.id} value={b.id}>{location(b)}</option>)}</select></label>
      <button disabled={busy || !selection[u.id]} onClick={() => runTask(()=>linkMerchant(u.id, selection[u.id]))}>잔액·거래 내역 연결</button>
    </article>)}
    {shownReps.map(user => {
      const selected = selection[user.id] || "";
      const update = next => setSelection(items => ({ ...items, [user.id]: next }));
      const place = places.find(item => item.id === selected);
      const room = place?.room;
      const target = place?.booth?.id;
      const alreadyAssigned = booths.find(b => b.id === target)?.managerUids?.includes(user.id);
      const assigned = booths.filter(booth => booth.managerUids?.includes(user.id));
      // 처음 지정할 때만 장소 선택을 펼쳐 두고, 이미 장소가 있으면 버튼을 눌렀을 때만 연다.
      const formOpen = !assigned.length || editing === user.id;
      return <article className="booth-assignment" key={user.id}>
        <div className="adm-rep__head"><b>{user.name} · {user.studentId}</b>
          {assigned.length > 0 && <button type="button" className="plain adm-edit" aria-expanded={formOpen} onClick={() => setEditing(formOpen ? "" : user.id)}>{formOpen ? "닫기" : "장소 추가·변경"}</button>}
        </div>
        {assigned.map(booth => <div className="adm-rep__booth" key={booth.id}><a className="bm-inline-link" href={base + "booth-management.html?booth=" + encodeURIComponent(booth.id)}>{location(booth)} 설정 ›</a>{formOpen && <button type="button" className="danger" disabled={busy} onClick={() => change(booth.id, user.id, false)}>해제</button>}</div>)}
        {formOpen && <div className="adm-rep__form">
          {booths.filter(b=>['council-photo','council-keyring'].includes(b.id) && !assigned.some(a=>a.id===b.id)).map(b=>
            <button key={b.id} type="button" disabled={busy} onClick={()=>change(b.id,user.id,true)}>{b.name} 담당자로 지정</button>)}
          <LocationSearch options={places} value={selected} disabled={busy} onPick={update} />
          {room?.id === 'gym' && !target && <p>부스 관리에서 체육관 부스를 먼저 등록하세요.</p>}
          <button disabled={busy || !room || (room.id === 'gym' && !target) || alreadyAssigned} onClick={() => change(target || "", user.id, true, target ? null : room)}>{alreadyAssigned ? "지정됨" : "지정"}</button>
        </div>}
      </article>;
    })}
  </section>;
}

// 관리 첫 화면(시안 B '할 일 먼저'). 메뉴를 누르면 주소 끝(#settings 등)이 바뀌어
// 휴대폰의 뒤로 가기로 첫 화면에 돌아올 수 있다.
const operationSwitches = [
  ["systemOpen", "사이트 운영"],
  ["paymentsEnabled", "결제"],
  ["reservationsEnabled", "온라인 예약·예약 결제"],
  ["topupEnabled", "충전 신청·지급"],
  ["autoTopupEnabled", "은행 알림 자동 충전"],
  ["newTopupsEnabled", "신규 자동 충전 접수 (꺼도 기존 대기·연장·입금 대조 유지)"],
  ["refundEnabled", "환불·결제 취소"],
  ["topupTestEnabled", "1원 테스트 충전"],
];
const operationShort = { systemOpen: "사이트", paymentsEnabled: "결제", reservationsEnabled: "온라인 예약", topupEnabled: "충전", autoTopupEnabled: "자동 충전", newTopupsEnabled: "신규 접수", refundEnabled: "환불", topupTestEnabled: "테스트 충전" };
const roleOptions = ["member", "teacher", "booth_rep", "admin2", "admin3", "deposit_checker", "admin1"];

function useAdminView() {
  const [view, setView] = useState(currentView);
  useEffect(() => {
    const sync = () => { setView(currentView()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  return view;
}

function operationSummary(config) {
  const on = operationSwitches.filter(([k]) => config[k]).map(([k]) => operationShort[k]);
  const off = operationSwitches.filter(([k]) => !config[k]).map(([k]) => operationShort[k]);
  if (!config.systemOpen) return "사이트 운영 멈춤";
  if (config.festivalEnded) return "축제 종료 모드";
  if (config.collectorPaused) return "신규 자동 충전 접수 중지 · 수집기 관리에서 확인";
  if (!off.length) return "모두 켜짐";
  return `${on.join("·")} 켜짐, ${off.join("·")} 멈춤`;
}

function MenuLink({ to, href, title, note, onOpen }) {
  return <a className="adm-link" href={href ?? ("#" + to)} onClick={onOpen && (e => { e.preventDefault(); onOpen(to); })}>
    <span><b>{title}</b>{note && <small>{note}</small>}</span><span aria-hidden="true" className="adm-link__go">›</span>
  </a>;
}

// 첫 화면에 필요한 숫자만 가볍게 모은다: 집계(count)와 부스 대표·정산 대기 계정(소수)만 읽는다.
function useAdminOverview(enabled) {
  const [data, setData] = useState({});
  async function load() {
    const usersRef = collection(db, "users");
    const tasks = {
      counts: Promise.all([getCountFromServer(usersRef), getCountFromServer(query(usersRef, where("status", "==", "active")))])
        .then(([all, active]) => ({ total: all.data().count, active: active.data().count })),
      requests: httpsCallable(functions, "listProfileChangeRequests")().then(r => r.data?.requests || []),
      council: httpsCallable(functions, "getStudentCouncilSummary")().then(r => r.data),
      people: getDocs(query(usersRef, where("role", "in", ["booth_rep", "class_rep", "shop", "booth"])))
        .then(snap => snap.docs.map(d => ({ id: d.data().uid || d.id, ...d.data() }))),
      booths: httpsCallable(functions, "listManagedFestivalBooths")().then(r => r.data?.booths || []),
    };
    const results = await Promise.allSettled(Object.values(tasks));
    setData(Object.fromEntries(Object.keys(tasks).map((key, i) => [key, results[i].status === "fulfilled" ? results[i].value : null])));
  }
  useEffect(() => { if (enabled) void load(); }, [enabled]);
  return [data, load];
}

function CollectorStopLink({config}) {
  if (!config.collectorPaused) return null;
  return <MenuLink href="#collector" title="신규 자동 충전 접수 중지"
    note={config.collectorRecovered ? "수집기 연결 복구됨 · 은행 알림 확인 후 접수 재개하기" : "자동 충전 스위치와 별개로 중지됨 · 수집기 연결 확인하기"} />;
}

function DepositTasks({config}) {
  const [amount,setAmount]=useState(5000);
  const [counts,setCounts]=useState();
  useEffect(()=>{
    let live=true,loading=false;
    async function update() {
      if(loading || document.hidden) return;
      loading=true;
      try {
        const {data}=await httpsCallable(functions,"listPendingTopUpOrdersV2")({countsOnly:true,total:amount});
        if(live) setCounts(data);
      } catch { if(live) setCounts(null); }
      finally { loading=false; }
    }
    void update();
    const timer=setInterval(update,30000);
    document.addEventListener("visibilitychange",update);
    window.addEventListener("pageshow",update);
    return ()=>{live=false;clearInterval(timer);document.removeEventListener("visibilitychange",update);window.removeEventListener("pageshow",update);};
  },[amount]);
  const count=n=>Number.isInteger(n)?n+"건":counts===null?"조회 실패":"확인 중…";
  return <div className="adm-list" aria-label="입금 검토">
    <CollectorStopLink config={config} />
    {counts && <div className="adm-link">
      <span><b>입금 대기 {counts.pending}건 · 배정 대기 {counts.waiting}명</b>
        <small>기한 만료 {counts.expired}건 · 중복 의심 {counts.ambiguous}건</small>
        <small>미해결 알림 합계 {counts.unresolved?.toLocaleString("ko-KR")}원 (중복 가능)</small>
        <small>수집기 연결 {counts.online}/{counts.active}대</small>
      </span>
    </div>}
    <label className="adm-link"><span>사용 가능 고유 금액 <b>{counts?.total===amount?counts.available+"/"+counts.capacity:"…"}</b></span>
      <select value={amount} onChange={e=>setAmount(Number(e.target.value))} style={{width:"auto"}}>
        {Array.from({length:20},(_,i)=>(i+1)*1000).map(n=><option key={n} value={n}>{n.toLocaleString("ko-KR")}P</option>)}
      </select>
    </label>
    <MenuLink href={base+"deposit.html?review=new"} title={"새 입금 검토 · "+count(counts?.newCount)} note="기한 만료와 대조가 필요한 입금" />
    <MenuLink href={base+"deposit.html?review=held"} title={"보류 중 · "+count(counts?.heldCount)} note="추가 확인이 필요한 입금" />
  </div>;
}

function BoothPaymentControl({config,booths}) {
  const runTask=useAdminTask();
  const [id,select]=useState(""), [busy,setBusy]=useState(false), [message,setMessage]=useState("");
  const stopped=config.paymentStops?.[id]===true;
  const options=[{id:"council",name:"학생회 부스"},...(booths||[]).filter(b=>b.id!=="council")];
  const selected=options.find(b=>b.id===id);
  function choose(next) {
    select(next);
    setMessage("");
  }
  async function change() {
    if (!selected || busy) return;
    const name=boothLabel(selected);
    if(!window.confirm(name+" 결제를 "+(stopped?"재개":"중지")+"할까요?"))return;
    setBusy(true);setMessage("");
    try {
      await httpsCallable(functions,"saveOperationalConfig",{limitedUseAppCheckTokens:true})({boothPayments:{id,paused:!stopped}});
      setMessage(name+" 결제를 "+(stopped?"재개":"중지")+"했습니다.");
    } catch(error){setMessage(friendlyError(error));}
    finally {setBusy(false);}
  }
  return <section className="panel admin-settings">
    <h2>부스별 결제</h2>
    <BoothSearch booths={options} value={id} disabled={busy} onPick={choose}
      onEdit={()=>choose("")} stops={config.paymentStops} />
    <p className="hint">중지하면 새 예약과 QR 발급, 기존 주문의 결제가 차단됩니다. 결제 기한은 계속 흐르며 수령과 환불은 그대로 가능합니다.</p>
    <button type="button" className={stopped?"":"danger"} disabled={busy || !selected} onClick={()=>runTask(change)}>{stopped?"이 부스 결제 재개":"이 부스 결제 중지"}</button>
    {message&&<p role="status">{message}</p>}
  </section>;
}

function AdminHome({ config, onOpen }) {
  const runTask=useAdminTask();
  const [data, reload] = useAdminOverview(true);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const { counts, requests, council, people, booths } = data;
  const reps = (people || []).filter(u => u.status === "active" && normalizeRole(u.role) === "booth_rep");
  const unlinked = (people || []).filter(u => !u.systemMerchant && normalizeRole(u.role) === "shop");
  const unplaced = booths ? reps.filter(u => !booths.some(b => b.managerUids?.includes(u.id))) : [];
  const total = (requests?.length || 0) + (unlinked.length ? 1 : 0) + (unplaced.length ? 1 : 0);
  const names = list => list.slice(0, 3).map(u => u.studentId ? `${u.name} ${u.studentId}` : u.name).join(", ") + (list.length > 3 ? ` 외 ${list.length - 3}명` : "");
  async function toggleFestival(){
    const festivalEnded=!config.festivalEnded;
    if(!window.confirm(festivalEnded?"신규 충전·예약·결제와 QR 발급을 중지할까요? 기존 입금 대조와 환불·정산은 유지합니다.":"축제 종료 모드를 해제하고 이전 운영 설정을 적용할까요?"))return;
    setBusy(true);
    try{
      const result=await httpsCallable(functions,"saveOperationalConfig",{limitedUseAppCheckTokens:true})({festivalEnded});
      if(result.data.festivalEnded!==festivalEnded) throw new Error('운영 상태를 확인해 주세요.');
    }catch(error){window.alert(friendlyError(error));}
    finally{setBusy(false);}
  }
  const healthy = !config.festivalEnded && config.systemOpen && config.paymentsEnabled && !config.collectorPaused;
  async function review(item, approve) {
    setBusy(true); setMsg("");
    try { setMsg(await reviewProfileChange(item, approve)); await reload(); }
    catch (error) { if (error) setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  return <div className="adm">
    <p className={`adm-state ${healthy ? "" : "adm-state--off"}`}><span aria-hidden="true" />{config.festivalEnded ? "축제 종료 모드" : healthy ? "정상 운영 중" : !config.systemOpen ? "사이트 운영 멈춤" : !config.paymentsEnabled ? "결제 멈춤" : "신규 자동 충전 접수 중지"}</p>
    <h2 className="adm-group">입금 확인</h2>
    <DepositTasks config={config} />
    <section className="adm-todo" aria-labelledby="adm-todo-title">
      <h2 id="adm-todo-title">계정·부스 처리 {data.requests !== undefined && <span className="adm-count">{total}</span>}</h2>
      {data.requests === undefined && <p className="adm-empty">확인하는 중…</p>}
      {data.requests !== undefined && total === 0 && <p className="adm-empty">지금 처리할 일이 없어요.</p>}
      {requests?.map(item => <div className="adm-req" key={item.id}>
        <span><b>이름·학번 수정 요청</b><small>{item.currentName} {item.currentStudentId} → {item.requestedName} {item.requestedStudentId}</small></span>
        <div className="adm-req__actions">
          <button type="button" disabled={busy} onClick={() => runTask(()=>review(item, true))}>승인</button>
          <button type="button" className="plain adm-reject" disabled={busy} onClick={() => runTask(()=>review(item, false))}>반려</button>
        </div>
      </div>)}
      {unlinked.length > 0 && <MenuLink to="booths" title={`정산 계정 연결 ${unlinked.length}건`} note={names(unlinked)} onOpen={onOpen} />}
      {unplaced.length > 0 && <MenuLink to="booths" title={`장소 없는 부스 대표 ${unplaced.length}명`} note={names(unplaced)} onOpen={onOpen} />}
      {msg && <p className="notice" role="status">{msg}</p>}
    </section>
    <BoothPaymentControl config={config} booths={booths} />
    <h2 className="adm-group">운영</h2>
    <div className="adm-list" role="group" aria-label="운영 메뉴">
      <MenuLink href={base + "reservation/admin.html"} title="학생회 부스 운영" note="예약 조회·수령·보류·미수령 처리" />
      <MenuLink to="banners" title={adminViews.banners} note="부스 신청 승인·이미지 등록·순서·노출 시간" onOpen={onOpen} />
      <MenuLink to="settings" title="운영 설정" note={operationSummary(config)} onOpen={onOpen} />
      <MenuLink to="council" title="학생회 예약 정산" note={council ? `보유 ${won(council.studentCouncilBalance)} · ${council.reservationPaymentCount}건` : "누적 결제와 보유 포인트"} onOpen={onOpen} />
      <MenuLink to="collector" title={adminViews.collector} note="자동 입금에 사용할 기기와 담당 계정 연결" onOpen={onOpen} />
      <MenuLink to="recovery" title="정산 불일치 검사 및 결제 처리 확인" note="API 사용량·App Check 오류 기록·계정 잔액·입금·주문·환불 대조" onOpen={onOpen} />
    </div>
    <h2 className="adm-group">사람과 부스</h2>
    <div className="adm-list" role="group" aria-label="계정 메뉴">
      <MenuLink to="appreciation" title="응모권 관리" note="학생별 누적 수량 조회·추가" onOpen={onOpen} />
      <MenuLink href={base + "donation-qr.html"} title="기부 QR" note="현장 기부 접수" />
      <MenuLink to="donationFund" title="기부금 조회" note="포인트 기부 접수액·환불액·순기부금" onOpen={onOpen} />
      <MenuLink to="donationRewards" title={adminViews.donationRewards} note="포인트 기부 단위와 지급 장수" onOpen={onOpen} />
      <MenuLink to="accounts" title="계정과 등급" note={counts ? `${counts.total}명 · 활성 ${counts.active}명` : "등급 변경·계정 정지"} onOpen={onOpen} />
      <MenuLink href={base + "booth-management.html"} title="부스 운영 설정" note="부스 정보·상품·예약·현장 결제·매출 관리" />
      <MenuLink to="booths" title="부스 담당자 지정" note={people ? `부스 대표 ${reps.length}명` : "반·특수실 부스 연결"} onOpen={onOpen} />
    </div>
    <h2 className="adm-group">축제 종료</h2>
    <div className="panel admin-settings">
      <p className="hint">신규 충전·예약·결제와 QR 발급을 중지합니다. 기존 입금 대조, 수령, 환불과 정산은 기존 설정에 따라 가능합니다.</p>
      <button type="button" className="secondary" disabled={busy} onClick={()=>runTask(toggleFestival)}>{config.festivalEnded?"축제 종료 모드 해제":"축제 종료 모드 켜기"}</button>
    </div>
    <h2 className="adm-group">기록</h2>
    <div className="adm-list" role="group" aria-label="기록 메뉴">
      <MenuLink to="history" title="전체 결제 내역" onOpen={onOpen} />
      <MenuLink to="errors" title="오류 문의 조회" onOpen={onOpen} />
      <MenuLink to="audit" title="감사 로그" onOpen={onOpen} />
      <MenuLink to="records" title="기록 다운로드" note="전체 로그·결제 내역·분야별 기록 CSV" onOpen={onOpen} />
    </div>
  </div>;
}

const accountFilters = [
  ["all", "전체 사용자", []],
  ["members", "일반회원", [where("role", "in", ["member", "student"])]],
  ["admin1", "1급 관리자", [where("role", "in", ["admin1", "admin"])]],
  ["admin2", "2급 관리자", [where("role", "in", ["admin2", "field_admin"])]],
  ["admin3", "3급 관리자", [where("role", "==", "admin3")]],
  ["deposit_checker", "입금 확인 담당자", [where("role", "==", "deposit_checker")]],
  ["reps", "부스 대표", [where("role", "in", ["booth_rep", "class_rep"])]],
  ["teachers", "교사", [where("isTeacher", "==", true)]],
  ["suspended", "정지", [where("status", "==", "suspended")]],
  ["pending", "정산 대기", [where("role", "in", ["shop", "booth"])]],
];

// 계정 전체(축제 당일 200명 이상)를 한꺼번에 읽지 않는다. 검색하거나 등급을 골랐을 때 그 계정만 읽는다.
function AccountList({ profile, accounts, filter, setFilter, changeRole, changeStatus, releaseStudentId }) {
  const [text, setText] = useState(""), [error, setError] = useState("");
  const { users, loading, loaded, run, reload, hasMore, loadMore } = accounts;
  const [selected, setSelected] = useState([]);
  const [newRole, setNewRole] = useState("");
  const isEligible = u => !isProtectedAccount(profile.id, u.id, u) && !u.withdrawalId &&
    roleOptions.includes(displayRole(u)) && ["active","suspended"].includes(u.status);
  const selectedIds = new Set(selected.map(u => u.id));
  const pending = selected.filter(u => displayRole(u) !== newRole);
  const teacherConflict = selected.some(u => displayRole(u) === "teacher") && !["","member","teacher"].includes(newRole);
  const visibleUsers = users.filter(user => {
    if (filter === "reps") return displayRole(user) === "booth_rep";
    if (filter === "teachers") return displayRole(user) === "teacher";
    if (filter === "members") return !user.systemMerchant && displayRole(user) === "member";
    if (["admin1", "admin2", "admin3", "deposit_checker"].includes(filter)) return displayRole(user) === filter;
    return true;
  });
  async function search(e) {
    e.preventDefault();
    const constraints = userSearchConstraints(text);
    setError("");
    if (!constraints) return setError("학번이나 이름을 입력하세요.");
    setFilter("");
    await run(constraints, USER_QUERY_LIMIT);
  }
  async function pick([key, , constraints]) {
    setError(""); setFilter(key); setText("");
    await run(constraints, USER_QUERY_LIMIT);
  }
  return <section className="panel adm-accounts">
    <form className="adm-search" onSubmit={search}>
      <input type="search" aria-label="학번이나 이름" value={text} onChange={e => setText(e.target.value)} placeholder="학번이나 이름" />
      <button type="submit" disabled={loading}>{loading ? "찾는 중…" : "찾기"}</button>
    </form>
    <select className="adm-filter" aria-label="등급으로 보기" value={filter} disabled={loading}
      onChange={e => { const item = accountFilters.find(f => f[0] === e.target.value); if (item) void pick(item); }}>
      <option value="" disabled>등급으로 보기</option>
      {accountFilters.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    {error && <p className="error">{error}</p>}
    {!loaded && !loading && <p className="hint">학번·이름 앞부분으로 찾거나 등급을 골라 필요한 계정만 불러오세요.</p>}
    {loaded && <div className="adm-acc-meta"><span>{visibleUsers.length}명{hasMore ? " 이상" : ""}</span><button type="button" className="plain adm-refresh" onClick={() => void reload()} disabled={loading}><RefreshCw aria-hidden="true" /> 다시 불러오기</button></div>}
    {loaded && !visibleUsers.length && !hasMore && <p className="empty">찾는 계정이 없어요.</p>}
    {(loaded || selected.length > 0) && <section className="adm-bulk" aria-label="등급 일괄 변경">
      <strong>등급 일괄 변경 · {selected.length}/50명 선택</strong>
      <p className="hint">검색을 바꿔도 선택이 유지됩니다. 정지 상태는 바뀌지 않습니다.</p>
      <div className="adm-bulk-actions">
        <button type="button" className="secondary" disabled={loading || selected.length >= 50}
          onClick={() => setSelected([...selected, ...visibleUsers.filter(u => isEligible(u) && !selectedIds.has(u.id))].slice(0,50))}>표시된 계정 추가</button>
        <button type="button" className="secondary" onClick={() => { setSelected([]); setNewRole(""); }} disabled={!selected.length}>선택 해제</button>
      </div>
      {selected.length > 0 && <>
        <details><summary>선택한 명단 확인 · 개별 해제</summary>
          {selected.map(u => <button key={u.id} type="button" className="plain" onClick={() => setSelected(selected.filter(x => x.id !== u.id))}>
            {u.name} · {u.studentId || "학번 없음"} · {roles[displayRole(u)]} {u.status === "suspended" && "(정지)"} ×
          </button>)}
        </details>
        <select value={newRole} aria-label="변경할 등급" onChange={e => setNewRole(e.target.value)}>
          <option value="">변경할 등급 선택</option>
          {roleOptions.map(r => <option key={r} value={r}>{roles[r]}</option>)}
        </select>
        {teacherConflict && <p className="error">교사는 일반회원으로만 변경할 수 있습니다. 명단을 확인하세요.</p>}
        <button type="button" disabled={loading || !newRole || teacherConflict || !pending.length}
          onClick={async () => {
            if (await changeRole(pending, newRole)) { setSelected([]); setNewRole(""); }
          }}>{newRole ? pending.length + "명 등급 변경" : "등급 일괄 변경"}</button>
      </>}
    </section>}
    <ul className="adm-acc-list">
      {visibleUsers.map(u => {
        const locked = !isEligible(u) || selectedIds.has(u.id) || loading;
        const suspended = u.status === "suspended";
        const teacher = displayRole(u) === "teacher";
        // 학번 해제는 학번으로 찾았을 때만 보여 준다. 다른 사람이 차지한 학번을 풀 때 쓴다.
        const releasable = !filter && !locked && /^\d{1,10}$/.test(u.studentId || "") && ["member", "booth_rep"].includes(displayRole(u));
        return <li key={u.id} className={suspended ? "is-suspended" : ""}>
          {isEligible(u) && <label className="adm-bulk-check">
            <input type="checkbox" checked={selectedIds.has(u.id)} aria-label={(u.name || "") + " " + (u.studentId || "") + " 일괄 변경 선택"}
              disabled={loading || (!selectedIds.has(u.id) && selected.length >= 50)}
              onChange={e => setSelected(e.target.checked ? [...selected,u] : selected.filter(x => x.id !== u.id))} />일괄 변경에 포함
          </label>}
          <div className="adm-acc__head">
            <span><b>{u.name || "-"}</b><small>{u.studentId || "학번 없음"} · {won(u.balance)}</small></span>
            <span className={`account-status ${suspended ? "suspended" : "active"}`}>{suspended ? "정지" : "활성"}</span>
          </div>
          <div className="adm-acc__actions">
            <select disabled={normalizeRole(u.role) === "shop" || locked} aria-label={`${u.name} 등급`} value={displayRole(u)} onChange={e => changeRole(u, e.target.value)}>
              {(teacher ? ["teacher", "member"] : roleOptions).map(r => <option key={r} value={r}>{roles[r]}</option>)}
              {normalizeRole(u.role) === "shop" && <option disabled value="shop">정산 연결 대기</option>}
              {u.role === "settlement" && <option disabled value="settlement">부스 정산 계정</option>}
            </select>
            <button type="button" className={suspended ? "secondary" : "danger"} disabled={locked} onClick={() => changeStatus(u)}>{suspended ? "정지 해제" : "계정 정지"}</button>
            {releasable && <button type="button" className="secondary adm-acc__release" onClick={() => releaseStudentId(u)}>학번 해제</button>}
          </div>
          {teacher && !locked && <small className="hint">교사는 회원으로만 되돌릴 수 있어요.</small>}
        </li>;
      })}
    </ul>
    {hasMore && <button type="button" className="secondary adm-more" disabled={loading} onClick={loadMore}>{loading ? "불러오는 중…" : `${USER_QUERY_LIMIT}명 더 보기`}</button>}
  </section>;
}

export function Admin({ config, profile }) {
  const [form, setForm] = useState(config),
    [msg, setMsg] = useState("");
  const view = useAdminView();
  const canManage = isAdmin1(profile);
  // 계정 목록은 '계정과 등급'·'부스 담당자 지정'을 열 때만 읽는다.
  const onError = () => setMsg("계정 목록을 불러올 수 없습니다.");
  const [filter, setFilter] = useState("");
  const accounts = useUserQuery(onError);
  const reps = useUserQuery(onError);
  useActionProgress(accounts.loading || reps.loading, "회원 목록을 불러오고 있어요");
  // 담당자 지정은 부스 대표·정산 대기 계정만 읽는다.
  useEffect(() => { if (canManage && view === "booths") void reps.run([where("role", "in", BOOTH_ROLES)]); }, [canManage, view]);
  const refreshUser = uid => Promise.all([accounts.refreshUser(uid), reps.refreshUser(uid)]);
  useEffect(() => setForm(config), [config]);
  useEffect(() => setMsg(""), [view]);
  function open(to) {
    window.history.pushState({ adminView: to }, "", `#${to}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
  const accessLock = useRef(false);
  const [accessBusy, setAccessBusy] = useState(false);
  useActionProgress(accessBusy, "관리 작업을 처리하고 있어요");
  function saveAccess(payload, selected, message) {
    return runAccessChange(accessLock, setAccessBusy, async () => {
      setMsg("");
      try {
        const { data } = await httpsCallable(functions, "updateUserAccess", { limitedUseAppCheckTokens: true })(payload);
        const changes = data.changes || [{uid:data.uid,role:data.role,status:data.status,clearSession:data.status !== "active"}];
        accounts.applyChanges(changes);
        reps.applyChanges(changes, payload.role === "booth_rep" ? selected : []);
        setMsg(message);
        return changes;
      } catch (e) {
        setMsg(friendlyError(e));
        return false;
      }
    });
  }
  function changeRole(input, role) {
    const list = Array.isArray(input) ? input : [input];
    if (accessLock.current || !list.length || list.length > 50 || !roleOptions.includes(role)) return false;
    if (role === "teacher" && !window.confirm("교사로 변경하면 회원으로만 되돌릴 수 있습니다. 계속할까요?")) return false;
    const warnings = [];
    if (role === "admin1") warnings.push("1급 관리자는 충전과 계정 관리를 포함한 모든 관리자 권한을 갖습니다.");
    if (role === "admin2") warnings.push("2급은 학생회 부스를 운영합니다.");
    if (role === "admin3") warnings.push("3급은 학생회를 찾아라를 운영합니다.");
    if (list.some(u => displayRole(u) === "booth_rep")) warnings.push("기존 부스 담당 연결이 해제됩니다.");
    const names = list.map(u => (u.name || "이름 없음") + " · " + (u.studentId || "학번 없음") + " · " + roles[displayRole(u)]);
    if (!window.confirm([list.length + "명을 " + roles[role] + "(으)로 변경할까요?", ...warnings, ...names].join("\n"))) return false;
    const targets = list.map(u => ({uid:u.id,role:displayRole(u),status:u.status}));
    return saveAccess({targets, role}, list, list.length + "명의 등급을 " + roles[role] + "(으)로 변경했습니다.");
  }
  function changeStatus(u) {
    if (accessLock.current) return;
    const status = u.status === "suspended" ? "active" : "suspended";
    if (!window.confirm(u.name + " 계정을 " + (status === "suspended" ? "정지" : "해제") + "합니까?")) return;
    return saveAccess({uid:u.id,role:displayRole(u),status,expectedStatus:u.status}, [u], u.name + " 계정 상태를 변경했습니다.");
  }
  async function releaseStudentId(u) {
    if (!window.confirm(`${u.name || "이 계정"}의 학번 ${u.studentId}을(를) 해제합니까?\n이 계정은 학번이 비워지고 정지됩니다. 잔액과 거래 기록은 남고, 학번 주인이 이 학번으로 새로 가입할 수 있습니다.`)) return;
    try {
      await httpsCallable(functions, "releaseStudentId", { limitedUseAppCheckTokens: true })({ uid: u.id, studentId: u.studentId });
      void refreshUser(u.id);
      setMsg(`학번 ${u.studentId}을(를) 해제하고 ${u.name} 계정을 정지했습니다.`);
    } catch (e) { setMsg(friendlyError(e)); }
  }
  async function save(e) {
    e.preventDefault();
    if (!canManage) return;
    const min = validAmount(form.minPayment),
      max = validAmount(form.maxPayment);
    if (!min || !max || min > max)
      return setMsg("결제 최소·최대 금액을 확인하세요.");
    try {
      await httpsCallable(functions, "saveOperationalConfig", { limitedUseAppCheckTokens: true })({ config: { ...form, minPayment: min, maxPayment: max, maxTopupAmount: validAmount(form.maxTopupAmount) || 50000, qrExpirySeconds: Math.min(Math.max(validAmount(form.qrExpirySeconds) || 180, 60), 300), topupOrderExpirySeconds: 180 } });
      setMsg("운영 설정이 저장되었습니다.");
      alert("운영 설정이 저장되었습니다.");
    } catch (e) { setMsg(friendlyError(e)); }
  }

  if (view === "donationFund" && ["admin1","admin2","admin3"].includes(normalizeRole(profile.role))) return <>
    <div className="adm-sub"><button type="button" className="plain adm-back" onClick={navigateBackFromAdmin}>‹ 관리</button><h2>기부금 조회</h2></div>
    <DonationFund />
  </>;
  if (["appreciation","banners","donationRewards"].includes(view) && canManage) return <>
    <div className="adm-sub">
      <button type="button" className="plain adm-back" onClick={navigateBackFromAdmin}>‹ 관리</button>
      <h2>{adminViews[view]}</h2>
    </div>
    {view === "donationRewards" ? <DonationRewards /> : view === "banners" ? <BannerManager /> : <AppreciationManager />}
  </>;
  if (!canManage) return <div className="adm-list">
    <MenuLink to="donationFund" title="기부금 조회" note="포인트 기부 접수액·환불액·순기부금" onOpen={open} />
    {normalizeRole(profile.role) === "admin2" ? <>
      <MenuLink href={base + "donation-qr.html"} title="기부 QR" note="현장 일회용 기부 QR 발급·상태 확인" />
      <MenuLink href={base + "booth-management.html?booth=council-donate"} title="기부 내역" note="학생회 기부 부스의 포인트 기부 기록" />
      <MenuLink href={base + "reservation/admin.html"} title="학생회 부스 운영" note="예약·수령·접수 중지 관리" />
      <MenuLink href={base + "booth-management.html?booth=council-food"} title="학생회 부스 관리" note="먹거리·사진·키링 부스 운영 및 설정" />
    </> : <MenuLink href={base + "bingo-officer.html"} title="학생회를 찾아라" note="행사 운영·임원 QR·응모 명단" />}
  </div>;

  if (!view) return <AdminHome config={config} onOpen={open} />;
  return (
    <>
      <div className="adm-sub">
        <button type="button" className="plain adm-back" onClick={navigateBackFromAdmin}><span aria-hidden="true">‹</span> 관리</button>
        <h2>{adminViews[view]}</h2>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {view === "collector" && <CollectorRegistration config={config} />}
      {view === "errors" && <Suspense fallback="불러오는 중…"><ErrorAdmin /></Suspense>}
      {view === "audit" && <ActivityLogPanel />}
      {view === "records" && <RecordDownload />}
      {view === "council" && <><a className="button secondary" href={base+"booth-management.html?booth=council#refunds"}>학생회 환불 요청 확인</a><StudentCouncilSummary /></>}
      {view === "recovery" && <PaymentRecoveryAdmin />}
      {view === "history" && <HistoryList admin />}
      {view === "accounts" && <AccountList profile={profile} accounts={accounts} filter={filter} setFilter={setFilter} changeRole={changeRole} changeStatus={changeStatus} releaseStudentId={u=>runAccessChange(accessLock,setAccessBusy,()=>releaseStudentId(u))} />}
      {view === "booths" && <FestivalBoothManagers users={reps.users} refreshUser={refreshUser} changeRole={changeRole} />}

      {view === "settings" && <form className="panel admin-settings" onSubmit={e=>{e.preventDefault();void runAccessChange(accessLock,setAccessBusy,()=>save(e));}}>
        <CollectorStopLink config={config} />
        <div className="toggle-grid">
          {operationSwitches.map(([k, label]) => (
            <label className="switch-row" key={k}>
              <b>{label}</b>
              <input type="checkbox" checked={!!form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} />
            </label>
          ))}
        </div>
        <label>사이트 이름<input value={form.festivalName || ""} onChange={(e) => setForm({ ...form, festivalName: e.target.value })} /></label>
        <label>전체 공지<input value={form.announcement || ""} onChange={(e) => setForm({ ...form, announcement: e.target.value })} /></label>
        <label>입금 받을 계좌 이름<input value={form.bankAccountLabel || ""} maxLength={60} placeholder="예: 농협 복성고 학생회" onChange={(e) => setForm({ ...form, bankAccountLabel: e.target.value })} /></label>
        <label>입금 받을 계좌번호<input value={form.bankAccountNumber || ""} maxLength={32} inputMode="numeric" placeholder="예: 000-0000-0000-00" onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })} /></label>
        <p className="hint">충전 송금 안내에 이 계좌가 나옵니다. '1원 테스트 충전'을 켜면 충전 화면에 테스트 버튼이 생겨 1원부터 보낸 만큼 포인트로 충전됩니다. 테스트가 끝나면 꺼 주세요.</p>
        <p className="hint">자동 충전은 3분 안에 입금해야 하며, 만료 전에 한 번만 2분 연장할 수 있습니다. 지급이 완료된 금액은 즉시 다시 배정할 수 있습니다. 미입금 상태로 만료된 금액은 관리자가 확인하고 처리할 때까지 잠깁니다.</p>
        <p className="hint">온라인 예약을 끄면 새 예약과 미결제 예약의 연장·결제가 중지됩니다. 현장 QR은 결제 설정을 따릅니다. 중지 중 수신한 입금 알림은 지급 전에 검토하세요.</p>
        <button>운영 설정 저장</button>
      </form>}
    </>
  );
}

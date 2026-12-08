import { collection, getCountFromServer, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { isAdmin1, normalizeRole, roles } from "../app/shared";
import { useUserList } from "../app/useUserList";
import { HistoryList } from "../components/HistoryList";
import { friendlyError, validAmount, won } from "../domain";
import { db, functions } from "../firebase";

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

export function PaymentRecoveryAdmin() {
  const [rows, setRows] = useState([]), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function load() {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "listPaymentRecovery")();
      setRows(result.data.rows);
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
  const labels = { refund: "예약 환불 처리 중", reservation: "예약 결제 알림 실패", external: "외부 결제 알림 실패", audit: "최근 결제 로그 누락" };
  return <section className="panel"><h2>결제 처리 확인</h2>
    <p>처리 중인 예약 환불, 실패한 결제 알림과 최근 거래 100건의 로그 누락을 확인합니다.</p>
    <button type="button" className="secondary" disabled={busy} onClick={load}>상태 확인</button>
    {rows.map(row => <div className="external-merchant-row" key={row.kind + row.id}><div><b>{labels[row.kind]}</b><small>{row.id}</small>{row.at > 0 && <small>{new Date(row.at).toLocaleString("ko-KR")}</small>}{row.error && <small>{row.error}</small>}</div><button type="button" disabled={busy} onClick={() => retry(row)}>다시 처리</button></div>)}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function ExternalMerchantAdmin() {
  const [data, setData] = useState({ requests: [], merchants: [] }),
    [msg, setMsg] = useState(""),
    [issued, setIssued] = useState(null),
    [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try { setData((await httpsCallable(functions, "listExternalMerchantIntegrationsV2")()).data); }
    catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function approve(ownerUid, approved) {
    if (!approved && !window.confirm("이 외부 사이트 연동 신청을 반려합니까?")) return;
    setBusy(true); setMsg("");
    try {
      const result = await httpsCallable(functions, "approveExternalMerchantIntegration", { limitedUseAppCheckTokens: true })({ ownerUid, approved });
      if (approved) setIssued(result.data);
      setMsg(approved ? "연동을 승인하고 새 API Key를 발급했습니다. 아래 값을 담당자에게 안전하게 전달하세요." : "연동 신청을 반려했습니다.");
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function setStatus(merchantId, status) {
    if (!window.confirm(status === "disabled" ? "이 외부 사이트 연동을 중지합니까?" : "이 외부 사이트 연동을 다시 활성화합니까?")) return;
    setBusy(true); setMsg("");
    try { await httpsCallable(functions, "setExternalMerchantStatus", { limitedUseAppCheckTokens: true })({ merchantId, status }); await load(); }
    catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function rotate(merchantId) {
    if (!window.confirm("기존 API Key는 즉시 무효화됩니다. 새 키를 발급합니까?")) return;
    setBusy(true); setMsg("");
    try { setIssued((await httpsCallable(functions, "rotateExternalMerchantApiKey", { limitedUseAppCheckTokens: true })({ merchantId })).data); setMsg("새 API Key를 발급했습니다. 기존 키는 더 이상 사용할 수 없습니다."); }
    catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  return <section className="panel external-admin">
    <div className="section-heading"><div><h2>외부 사이트 연결</h2><p className="hint">상점이 신청한 외부 결제 연동을 승인하고 API Key를 발급합니다.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>새로고침</button></div>
    {issued && <div className="external-secret"><h3>발급 정보 — 지금만 표시됩니다</h3><p>API Key와 콜백 검증값은 외부 사이트의 서버 환경변수에만 저장하세요.</p><label>Merchant ID<input readOnly value={issued.merchantId} /></label><label>API Key<input readOnly value={issued.apiKey} /></label><label>콜백 검증값<input readOnly value={issued.callbackSecret} /></label><label>등록된 Callback URL<input readOnly value={issued.callbackUrl} /></label><label>등록된 복귀 URL<input readOnly value={issued.returnUrl} /></label></div>}
    <h3>승인 대기</h3>
    <div className="list">{!data.requests.filter((item) => item.status === "pending").length && <div className="empty">승인 대기 중인 신청이 없습니다.</div>}{data.requests.filter((item) => item.status === "pending").map((item) => <article className="external-merchant-row" key={item.id}><div><b>{item.displayName}</b><small>{item.shopName} · {item.siteUrl}</small><small>담당자: {item.studentId} {item.contactName} · {item.contact}</small><small>목적: {item.purpose}</small><small>Codespace: {item.codespaceUrl} · 백엔드: {item.backend}</small><small>신청자 API 키: {item.hasApiKey ? item.publicApiKey : "미발급"}</small><small>Callback: {item.callbackUrl}</small><small>복귀: {item.returnUrl}</small></div><div><button disabled={busy} onClick={() => approve(item.ownerUid, true)}>승인·키 발급</button><button className="danger" disabled={busy} onClick={() => approve(item.ownerUid, false)}>반려</button></div></article>)}</div>
    <h3>승인된 외부 사이트</h3>
    <div className="list">{!data.merchants.length && <div className="empty">승인된 외부 사이트가 없습니다.</div>}{data.merchants.map((merchant) => <article className="external-merchant-row" key={merchant.id}><div><b>{merchant.displayName}</b><small>{merchant.id} · {merchant.shopName}</small><small>{merchant.siteUrl}</small><small>상태: {merchant.status === "active" ? "활성" : "중지"}</small></div><div><button className="secondary" disabled={busy} onClick={() => rotate(merchant.id)}>키 재발급</button><button className={merchant.status === "active" ? "danger" : "secondary"} disabled={busy} onClick={() => setStatus(merchant.id, merchant.status === "active" ? "disabled" : "active")}>{merchant.status === "active" ? "연동 중지" : "연동 활성화"}</button></div></article>)}</div>
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

export function ProfileChangeRequestAdmin() {
  const [requests, setRequests] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const load = async () => {
    setBusy(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "listProfileChangeRequests", { limitedUseAppCheckTokens: true })();
      setRequests(result.data?.requests || []);
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, []);
  async function review(item, approve) {
    if (!window.confirm(`${item.currentName} (${item.currentStudentId})의 정보를 ${item.requestedName} (${item.requestedStudentId})로 ${approve ? "승인" : "반려"}합니까?`)) return;
    setBusy(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "reviewProfileChangeRequest", { limitedUseAppCheckTokens: true })({ uid: item.uid, approve });
      const state = result.data?.state;
      setMsg(state === "approved" ? "정보 수정 요청을 승인했습니다." : state === "rejected" && result.data?.reason === "student_id_taken" ? "요청 학번이 이미 사용 중이어서 반려했습니다." : "정보 수정 요청을 반려했습니다.");
      await load();
    } catch (error) {
      setMsg(friendlyError(error));
      setBusy(false);
    }
  }
  return <section className="panel profile-change-admin">
    <div className="section-heading"><div><h2>이름·학번 수정 요청</h2><p className="hint">승인 시 학번 중복을 다시 검사한 뒤 계정 정보에 반영합니다.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>새로고침</button></div>
    {!requests.length && !busy && <p className="empty">처리 대기 중인 정보 수정 요청이 없습니다.</p>}
    <div className="list">{requests.map((item) => <article className="external-merchant-row" key={item.id}><div><b>{item.currentName} · {item.currentStudentId}</b><small>변경 요청: {item.requestedName} · {item.requestedStudentId}</small><small>요청 시각: {item.requestedAt ? new Date(item.requestedAt).toLocaleString("ko-KR") : "확인 중"}</small></div><div><button disabled={busy} onClick={() => review(item, true)}>승인</button><button className="danger" disabled={busy} onClick={() => review(item, false)}>반려</button></div></article>)}</div>
    {busy && <p className="hint">요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

function FestivalBoothManagers({ users }) {
  const [booths, setBooths] = useState([]), [selection, setSelection] = useState({}), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [rooms, setRooms] = useState([]);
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
  async function change(boothId, uid, assigned, room = null) {
    setBusy(true); setMessage("");
    try {
      await httpsCallable(functions, "setFestivalBoothManager", { limitedUseAppCheckTokens: true })({ boothId, uid, assigned, location: room && { roomId: room.id, floor: room.floor, name: room.name } });
      setSelection(items => ({ ...items, [uid]: "" }));
      setMessage(assigned ? "담당 부스를 지정했습니다." : "담당 부스를 해제했습니다.");
      await load();
    } catch (error) { setMessage(friendlyError(error)); }
    finally { setBusy(false); }
  }
  const eligible = users.filter(user => user.status === "active" && user.role === "class_rep");
  function location(booth) {
    const room = rooms.find(item => item.id === booth.roomId && item.floor === booth.floor);
    return `${booth.floor}층 · ${room?.name || booth.roomId} · ${booth.name}`;
  }
  return <section className="panel">
    <h2>반 부스 담당자 지정</h2>
    {!eligible.length && <p>활성 상태의 반 대표가 없습니다. 위 계정 현황에서 등급을 변경하세요.</p>}
    {eligible.map(user => {
      const selected = selection[user.id] || {};
      const update = next => setSelection(items => ({ ...items, [user.id]: next }));
      const classroom = selected.kind === "class";
      const candidates = rooms.filter(room => room.kind === selected.kind || (selected.kind === "special" && room.kind !== "class" && booths.some(b => b.floor === room.floor && b.roomId === room.id)));
      const group = room => classroom ? Number(room.id.slice(1).split("-")[0]) : room.floor;
      const groups = [...new Set(candidates.map(group))].sort((a,b) => a-b);
      const filtered = candidates.filter(room => group(room) === Number(selected.group));
      const room = filtered.find(item => item.id === selected.roomId);
      const existing = room ? booths.filter(b => b.roomId === room.id && b.floor === room.floor) : [];
      const target = existing.length === 1 ? existing[0].id : selected.boothId;
      const alreadyAssigned = booths.find(b => b.id === target)?.managerUids?.includes(user.id);
      const assigned = booths.filter(booth => booth.managerUids?.includes(user.id));
      return <article className="external-merchant-row" key={user.id}>
        <div><b>{user.name} · {user.studentId}</b>
          {assigned.map(booth => <div key={booth.id}>{location(booth)} <button disabled={busy} onClick={() => change(booth.id, user.id, false)}>해제</button></div>)}
        </div>
        <div>
          <label>진행 장소<select value={selected.kind || ""} onChange={e => update({ kind: e.target.value })}><option value="">선택하세요</option><option value="class">교실</option><option value="special">특수실</option></select></label>
          {selected.kind && <label>{classroom ? "학년" : "층"}<select value={selected.group || ""} onChange={e => update({ kind: selected.kind, group: e.target.value })}><option value="">선택하세요</option>{groups.map(n => <option key={n} value={n}>{n}{classroom ? "학년" : "층"}</option>)}</select></label>}
          {selected.group && <label>{classroom ? "반" : "특수실"}<select value={selected.roomId || ""} onChange={e => update({ ...selected, roomId: e.target.value, boothId: "" })}><option value="">선택하세요</option>{filtered.map(item => <option key={item.id} value={item.id}>{classroom ? item.id.split("-")[1] + "반" : item.name}</option>)}</select></label>}
          {existing.length > 1 && <label>부스<select value={selected.boothId || ""} onChange={e => update({ ...selected, boothId: e.target.value })}><option value="">선택하세요</option>{existing.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
          <button disabled={busy || !room || (existing.length > 0 && !target) || alreadyAssigned} onClick={() => change(target || (classroom ? "class-" + room.id.slice(1) : `room-${room.floor}-${room.id}`), user.id, true, existing.length ? null : room)}>{alreadyAssigned ? "지정됨" : "지정"}</button>
        </div>
      </article>;
    })}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function Admin({ config, profile }) {
  const [form, setForm] = useState(config),
    [msg, setMsg] = useState(""),
    [section, setSection] = useState("general"),
    [counts, setCounts] = useState(null);
  const canManage = isAdmin1(profile);
  // 계정 표는 '권한 관리' 탭을 열 때만 읽는다.
  const { users, loading, reload, refreshUser } = useUserList(canManage && section === "roles", "createdAt", () => setMsg("계정 목록을 불러올 수 없습니다."));
  useEffect(() => setForm(config), [config]);
  // 통계는 문서를 내려받지 않고 서버 집계(count)로만 계산한다.
  async function loadCounts() {
    try {
      const usersRef = collection(db, "users");
      const [all, active] = await Promise.all([getCountFromServer(usersRef), getCountFromServer(query(usersRef, where("status", "==", "active")))]);
      setCounts({ total: all.data().count, active: active.data().count });
    } catch { setCounts(null); }
  }
  useEffect(() => { if (canManage && section === "general") void loadCounts(); }, [canManage, section]);
  async function changeRole(u, role) {
    const current = normalizeRole(u.role);
    if (role === current) return;
    // 휴대폰에서 표를 스크롤하다 선택칸을 잘못 건드려도 바로 바뀌지 않게 확인을 받는다.
    const warning = role === "admin1" || role === "admin2" ? "\n관리자 권한은 포인트 충전과 계정 관리 기능을 사용할 수 있습니다." : "";
    if (!window.confirm(`${u.name || "이 계정"}의 권한을 ${roles[current] || current}에서 ${roles[role]}(으)로 변경합니까?${warning}`)) return;
    try {
      await httpsCallable(functions, "updateUserAccess", { limitedUseAppCheckTokens: true })({ uid: u.id, role, status: u.status === "suspended" ? "suspended" : "active" });
      void refreshUser(u.id);
      setMsg(`${u.name} 계정의 권한을 ${roles[role]}(으)로 변경했습니다.`);
    } catch (e) { setMsg(friendlyError(e)); }
  }
  async function changeStatus(u) {
    const status = u.status === "suspended" ? "active" : "suspended";
    if (!window.confirm(`${u.name} 계정을 ${status === "suspended" ? "정지" : "해제"}합니까?`)) return;
    try {
      await httpsCallable(functions, "updateUserAccess", { limitedUseAppCheckTokens: true })({ uid: u.id, role: normalizeRole(u.role), status });
      void refreshUser(u.id);
      setMsg(`${u.name} 계정을 ${status === "suspended" ? "정지" : "해제"}했습니다.`);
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
      await httpsCallable(functions, "saveOperationalConfig", { limitedUseAppCheckTokens: true })({ config: { ...form, minPayment: min, maxPayment: max, maxTopupAmount: validAmount(form.maxTopupAmount) || 50000, qrExpirySeconds: Math.min(Math.max(validAmount(form.qrExpirySeconds) || 180, 60), 300), topupOrderExpirySeconds: Math.min(Math.max(validAmount(form.topupOrderExpirySeconds) || 60, 60), 600) } });
      setMsg("운영 설정이 저장되었습니다.");
      alert("운영 설정이 저장되었습니다.");
    } catch (e) { setMsg(friendlyError(e)); }
  }
  return (
    <>
      <section className="panel admin-menu">
        <h2>관리자 메뉴</h2>
        <div className="admin-menu-buttons">
          <button type="button" className={section === "general" ? "active" : "secondary"} onClick={() => setSection("general")}>일반 관리</button>
          {canManage && <button type="button" className={section === "roles" ? "active" : "secondary"} onClick={() => setSection("roles")}>권한 관리</button>}
          {canManage && <button type="button" className={section === "external" ? "active" : "secondary"} onClick={() => setSection("external")}>외부 사이트 연결</button>}
        </div>
        {!canManage && <p className="hint">2급 관리자는 시스템 이름과 기능 허용 상태만 조회할 수 있습니다.</p>}
      </section>
      {msg && <p className="notice">{msg}</p>}
      {section === "general" && canManage && <>
      <section className="stats">
        <article>
          <span>사용자</span>
          <strong>{counts ? counts.total : "…"}</strong>
        </article>
        <article>
          <span>활성 계정</span>
          <strong>{counts ? counts.active : "…"}</strong>
        </article>
        <article><span>잔여 포인트</span><strong>축제 종료 후 기부</strong></article>
      </section>
      <StudentCouncilSummary />
      <PaymentRecoveryAdmin />
      <form className="panel admin-settings" onSubmit={save}>
        <h2>사이트 운영 설정</h2>
        <label>
          축제은행 이름
          <input
            value={form.festivalName || ""}
            onChange={(e) => setForm({ ...form, festivalName: e.target.value })}
          />
        </label>
        <label>
          전체 공지
          <input
            value={form.announcement || ""}
            onChange={(e) => setForm({ ...form, announcement: e.target.value })}
          />
        </label>
        <div className="toggle-grid">
          {[
            ["systemOpen", "사이트 운영"],
            ["paymentsEnabled", "결제"],
            ["topupEnabled", "충전 신청"],
            ["autoTopupEnabled", "은행 알림 자동 충전"],
            ["refundEnabled", "환불·결제 취소"],
          ].map(([k, label]) => (
            <label className="switch-row" key={k}>
              <b>{label}</b>
              <input
                type="checkbox"
                checked={!!form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.checked })}
              />
            </label>
          ))}
        </div>
        <label>
          자동 충전 입금 기한(초)
          <input inputMode="numeric" value={form.topupOrderExpirySeconds || 60} onChange={(e) => setForm({ ...form, topupOrderExpirySeconds: e.target.value.replace(/\D/g, "") })} />
          <small>60초부터 600초까지 설정할 수 있습니다. 이미 발급된 충전 요청에는 적용되지 않습니다.</small>
        </label>
        <button>운영 설정 저장</button>
      </form>
      </>}
      {section === "general" && !canManage && <section className="panel admin-readonly"><h2>사이트 운영 현황</h2><dl><div><dt>축제은행 이름</dt><dd>{config.festivalName}</dd></div><div><dt>사이트 운영</dt><dd>{config.systemOpen ? "허용" : "중지"}</dd></div><div><dt>결제</dt><dd>{config.paymentsEnabled ? "허용" : "중지"}</dd></div><div><dt>충전 신청</dt><dd>{config.topupEnabled ? "허용" : "중지"}</dd></div><div><dt>은행 알림 자동 충전</dt><dd>{config.autoTopupEnabled ? "허용" : "중지"}</dd></div></dl></section>}
      {canManage && section === "roles" && <>
      <section className="panel">
        <h2>계정 현황</h2>
        <button type="button" className="secondary" onClick={() => void reload()} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "새로고침"}</button>
        <div className="account-table-wrap">
          <table className="account-table">
            <thead>
              <tr><th>이름</th><th>학번</th><th>현재 등급</th><th>포인트</th><th>변경할 등급</th><th>계정 상태</th><th>관리</th></tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name || "-"}</td>
                  <td>{u.studentId || "-"}</td>
                  <td>{roles[normalizeRole(u.role)] || u.role}</td>
                  <td>{won(u.balance)}</td>
                  <td><select aria-label={`${u.name} 변경할 권한`} value={normalizeRole(u.role)} onChange={(e) => changeRole(u, e.target.value)}><option value="member">일반회원</option><option value="class_rep">반 대표</option><option value="shop">상점</option><option value="admin2">2급 관리자</option><option value="deposit_checker">입금 확인 담당자</option><option value="admin1">1급 관리자</option></select></td>
                  <td><span className={`account-status ${u.status === "suspended" ? "suspended" : "active"}`}>{u.status === "suspended" ? "정지" : "활성"}</span></td>
                  <td><button className={u.status === "suspended" ? "secondary" : "danger"} onClick={() => changeStatus(u)}>{u.status === "suspended" ? "정지 해제" : "계정 정지"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <FestivalBoothManagers users={users} />
      <section className="panel"><h2>정산 안내</h2><p>포인트는 현금으로 환급하거나 출금하지 않습니다. 축제 종료 후 남은 포인트는 지역 불우이웃 돕기 센터에 기부할 예정입니다. 결제 건 환불·결제 취소는 거래 내역에서 상대방 동의로 즉시 처리됩니다.</p></section>
      <ProfileChangeRequestAdmin />
      <HistoryList admin />
      </>}
      {canManage && section === "external" && <ExternalMerchantAdmin />}
    </>
  );
}

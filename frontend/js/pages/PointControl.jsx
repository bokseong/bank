import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isAdmin1, canCreditRole, normalizeRole, roles } from "../app/shared";
import { useUserList } from "../app/useUserList";
import { friendlyError, validAmount, won } from "../domain";
import { functions } from "../firebase";

export function PointControl({ profile, config }) {
  const [form, setForm] = useState({ uid: "", amount: "", memo: "" }),
    [search, setSearch] = useState(""),
    [msg, setMsg] = useState("");
  const fullAccess = isAdmin1(profile);
  const [matches, setMatches] = useState([]);
  const [lookingUp, setLookingUp] = useState(false);
  const sending = useRef(false);
  const [submitting,setSubmitting] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const { users, loading, reload, refreshUser } = useUserList(fullAccess, "name", () => setMsg("계정 목록을 불러올 수 없습니다."));
  useEffect(() => {
    if (fullAccess) return;
    let active = true;
    setMatches([]);
    setLookingUp(true);
    httpsCallable(functions, "findTopupRecipients")()
      .then(({ data }) => { if (active) setMatches(data.users); })
      .catch(error => { if (active) setMsg(friendlyError(error)); })
      .finally(() => { if (active) setLookingUp(false); });
    return () => { active = false; };
  }, [profile.id, fullAccess, reloadCount]);
  async function adjust(e) {
    e.preventDefault();
    if (sending.current) return;
    const amount = validAmount(form.amount);
    const recipient = visibleUsers.find(u => u.id === form.uid);
    if (!recipient || !amount) return setMsg("대상과 올바른 충전 금액을 입력하세요.");
    try {
      if (!window.confirm(`${recipient.name || "선택한 사용자"}에게 ${won(amount)}을 충전합니까?`)) return;
      if (!profile || !config?.topupEnabled) throw new Error("현재 포인트 충전이 중지되어 있습니다.");
      sending.current = true;
      setSubmitting(true);
      const memo = form.memo.trim().slice(0,80);
      const key = JSON.stringify(['pending-adjustment',profile.id,form.uid,amount,memo]);
      const operationId = sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key,operationId);
      await httpsCallable(functions, "adjustUserBalance", { limitedUseAppCheckTokens: true })({uid:form.uid,amount,memo,operationId});
      sessionStorage.removeItem(key);
      if (fullAccess) void refreshUser(form.uid);
      setForm({ uid: "", amount: "", memo: "" });
      setMsg("포인트 조절을 기록했습니다.");
    } catch (e) { setMsg(friendlyError(e)); } finally { sending.current=false; setSubmitting(false); }
  }
  const eligible = fullAccess ? users.filter(u => u.status === "active" && !u.systemMerchant && canCreditRole(profile.role, u.role)) : matches;
  const visibleUsers = eligible.filter(u => `${u.name || ""} ${u.studentId || ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const listLoading = fullAccess ? loading : lookingUp;
  return <><section className="panel point-control"><h2>포인트 충전</h2><p>{fullAccess ? "1급 관리자는 일반회원·교사·부스 대표·관리자 계정에 충전할 수 있습니다." : "2·3급 관리자는 활성 상태인 일반회원·교사·부스 대표에게 충전할 수 있습니다."} 모든 처리는 감사 로그에 남습니다.</p><form onSubmit={adjust}>
    <button type="button" className="secondary" onClick={() => {
      setMsg("");
      if (fullAccess) void reload();
      else setReloadCount(count => count + 1);
    }} disabled={listLoading}><RefreshCw /> {listLoading ? "불러오는 중…" : "계정 목록 새로고침"}</button>
    <label>이름·학번 검색<input value={search} onChange={(e) => {
      setSearch(e.target.value);
      setForm({ ...form, uid: "" });
    }} placeholder="예: 홍길동 또는 10101" /></label>
    <label>대상 계정<select required value={form.uid} onChange={(e) => setForm({ ...form, uid: e.target.value })}><option value="">선택하세요</option>{visibleUsers.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.studentId || "학번 없음"}{fullAccess && ` · ${roles[normalizeRole(u.role)] || u.role} · ${won(u.balance)}`}</option>)}</select></label>
    <label>충전 금액<input required inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, "") })} placeholder="예: 1000" /></label>
    <label>사유<input maxLength="80" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="예: 환전소 수기 정산" /></label>
    <button disabled={submitting}>충전 확인 및 저장</button>
  </form>{msg && <p className="notice">{msg}</p>}</section></>;
}

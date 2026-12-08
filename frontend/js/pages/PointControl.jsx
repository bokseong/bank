import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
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
  const lookupVersion = useRef(0);
  const { users, loading, reload, refreshUser } = useUserList(fullAccess, "name", () => setMsg("계정 목록을 불러올 수 없습니다."));
  async function lookup() {
    const version = ++lookupVersion.current;
    setLookingUp(true);
    setMsg("");
    try {
      const result = await httpsCallable(functions, "findTopupRecipients")({ term: search.trim() });
      if (version !== lookupVersion.current) return;
      setMatches(result.data.users);
      if (!result.data.users.length) setMsg("일치하는 충전 대상이 없습니다.");
    } catch (error) {
      if (version === lookupVersion.current) setMsg(friendlyError(error));
    } finally {
      if (version === lookupVersion.current) setLookingUp(false);
    }
  }
  async function adjust(e) {
    e.preventDefault();
    if (sending.current) return;
    const amount = validAmount(form.amount);
    if (!form.uid || !amount) return setMsg("대상과 올바른 충전 금액을 입력하세요.");
    try {
      if (!window.confirm(`${visibleUsers.find((u) => u.id === form.uid)?.name || "선택한 사용자"}에게 ${won(amount)}을 충전합니까?`)) return;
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
  const visibleUsers = fullAccess ? users.filter((u) => u.status === "active" && !u.systemMerchant && canCreditRole(profile.role, u.role) && `${u.name || ""} ${u.studentId || ""}`.toLowerCase().includes(search.trim().toLowerCase())) : matches;
  return <><section className="panel point-control"><h2>포인트 충전</h2><p>{isAdmin1(profile) ? "1급 관리자는 일반회원·부스 대표·상점·관리자 계정에 충전할 수 있습니다." : "2·3급 관리자는 일반회원·부스 대표 계정에 충전할 수 있습니다."} 모든 처리는 감사 로그에 남습니다.</p><form onSubmit={adjust}>
    {fullAccess && <button type="button" className="secondary" onClick={() => void reload()} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "계정 목록 새로고침"}</button>}
    <label>이름·학번 검색<input value={search} onChange={(e) => {
      setSearch(e.target.value);
      if (!fullAccess) {
        lookupVersion.current++;
        setMatches([]);
        setLookingUp(false);
        setForm({ ...form, uid: "" });
      }
    }} placeholder="예: 홍길동 또는 10101" /></label>
    {!fullAccess && <button type="button" className="secondary" onClick={lookup} disabled={lookingUp || !search.trim()}>정확한 이름·학번으로 조회</button>}
    <label>대상 계정<select required value={form.uid} onChange={(e) => setForm({ ...form, uid: e.target.value })}><option value="">선택하세요</option>{visibleUsers.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.studentId || "학번 없음"}{fullAccess && ` · ${roles[normalizeRole(u.role)] || u.role} · ${won(u.balance)}`}</option>)}</select></label>
    <label>충전 금액<input required inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, "") })} placeholder="예: 1000" /></label>
    <label>사유<input maxLength="80" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="예: 환전소 수기 정산" /></label>
    <button disabled={submitting}>충전 확인 및 저장</button>
  </form>{msg && <p className="notice">{msg}</p>}</section></>;
}

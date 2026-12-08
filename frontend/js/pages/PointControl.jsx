import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { isAdmin1, normalizeRole, roles, writeOperationalLog } from "../app/shared";
import { useUserList } from "../app/useUserList";
import { friendlyError, validAmount, won } from "../domain";
import { functions } from "../firebase";

export function PointControl({ profile, config }) {
  const [form, setForm] = useState({ uid: "", amount: "", memo: "" }),
    [search, setSearch] = useState(""),
    [msg, setMsg] = useState("");
  const { users, loading, reload, refreshUser } = useUserList(true, "name", () => setMsg("계정 목록을 불러올 수 없습니다."));
  async function adjust(e) {
    e.preventDefault();
    const amount = validAmount(form.amount);
    if (!form.uid || !amount) return setMsg("대상과 올바른 충전 금액을 입력하세요.");
    try {
      if (!window.confirm(`${users.find((u) => u.id === form.uid)?.name || "선택한 사용자"}에게 ${won(amount)}을 충전합니까?`)) return;
      if (!profile || !config?.topupEnabled) throw new Error("현재 포인트 충전이 중지되어 있습니다.");
      await httpsCallable(functions, "adjustUserBalance", { limitedUseAppCheckTokens: true })({ uid: form.uid, amount, memo: form.memo.trim().slice(0, 80) });
      void writeOperationalLog("points_adjusted", `${form.uid}:${amount}`);
      void refreshUser(form.uid);
      setForm({ uid: "", amount: "", memo: "" });
      setMsg("포인트 조절을 기록했습니다.");
    } catch (e) { setMsg(friendlyError(e)); }
  }
  const allowedRoles = isAdmin1(profile) ? ["member", "class_rep", "shop", "admin2", "admin1"] : ["member", "class_rep", "shop"];
  const visibleUsers = users.filter((u) => u.status === "active" && allowedRoles.includes(normalizeRole(u.role)) && `${u.name || ""} ${u.studentId || ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <><section className="panel point-control"><h2>포인트 충전</h2><p>{isAdmin1(profile) ? "1급 관리자는 모든 등급의 계정에 충전할 수 있습니다." : "2급 관리자는 일반회원과 상점 계정에만 충전할 수 있습니다."} 모든 처리는 감사 로그에 남습니다.</p><form onSubmit={adjust}>
    <button type="button" className="secondary" onClick={() => void reload()} disabled={loading}><RefreshCw /> {loading ? "불러오는 중…" : "계정 목록 새로고침"}</button>
    <label>이름·학번 검색<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="예: 홍길동 또는 10101" /></label>
    <label>대상 계정<select required value={form.uid} onChange={(e) => setForm({ ...form, uid: e.target.value })}><option value="">선택하세요</option>{visibleUsers.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.studentId || "학번 없음"} · {roles[normalizeRole(u.role)] || u.role} · {won(u.balance)}</option>)}</select></label>
    <label>충전 금액<input required inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, "") })} placeholder="예: 1000" /></label>
    <label>사유<input maxLength="80" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="예: 환전소 수기 정산" /></label>
    <button>충전 확인 및 저장</button>
  </form>{msg && <p className="notice">{msg}</p>}</section></>;
}

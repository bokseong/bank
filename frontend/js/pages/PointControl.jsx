import { useActionProgress } from "../app/useActionProgress";
import {httpsCallable} from '../app/deviceCall';
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isAdmin1, canCreditRole, displayRole, roles } from "../app/shared";
import { useUserList } from "../app/useUserList";
import { friendlyError, validAmount, won } from "../domain";
import { collection, getDocs, query, where } from "firebase/firestore";
import { functions } from "../firebase";
import { db } from "../firestoreClient";

function TopUpCorrection({users,initialUid,refreshUser,disabled}) {
  const [uid,setUid]=useState(initialUid);
  const user=users.find(u=>u.id===uid);
  return <section className="panel point-control">
    <h2>충전 정정</h2>
    <p>원거래당 한 번만 전액 또는 일부를 회수할 수 있습니다. 계좌로 돈이 이체되지는 않습니다.</p>
    <RecipientPicker prefix="correction" users={users} selected={user} disabled={disabled} onSelect={setUid} />
    <CorrectionHistory key={uid} user={user} refreshUser={refreshUser} disabled={disabled} />
  </section>;
}

function CorrectionHistory({user,refreshUser,disabled}) {
  const [rows,setRows]=useState(null), [selected,setSelected]=useState("");
  const [amount,setAmount]=useState(""), [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false), [message,setMessage]=useState("");
  const credit=rows?.find(row=>row.id===selected);
  useActionProgress(busy, "충전 내역을 처리하고 있어요");
  async function load() {
    if (busy || disabled) return;
    if (!user) {
      setMessage("학번이나 이름을 입력하고 검색 결과에서 회원을 선택하세요.");
      document.getElementById("correction-search")?.focus();
      return;
    }
    setRows(null);
    setBusy(true); setMessage(""); setSelected(""); setAmount(""); setReason("");
    try {
      const history=await getDocs(query(collection(db,"bank/ledger/transactions"),where("uid","==",user.id)));
      const entries=history.docs.map(snapshot=>({...snapshot.data(),id:snapshot.id}));
      const corrected=new Set(entries.filter(row=>row.type==="topup_correction").map(row=>row.originalTransactionId));
      setRows(entries.filter(row=>["adjustment","topup"].includes(row.type) && row.amount>0 && !corrected.has(row.id))
        .sort((a,b)=>(b.createdAt?.toMillis() || 0)-(a.createdAt?.toMillis() || 0)));
    } catch(error) {setMessage(friendlyError(error));}
    finally {setBusy(false);}
  }
  async function correct(e) {
    e.preventDefault();
    if (busy || disabled || !credit) return;
    const points=validAmount(amount,credit.amount);
    if (!points || !reason.trim()) return setMessage("원래 충전 금액 이내에서 회수할 포인트와 사유를 입력하세요.");
    if (!window.confirm(`${user.name}님의 ${credit.amount.toLocaleString()}P 충전에서 ${points.toLocaleString()}P를 회수할까요?\n일부만 회수해도 같은 거래는 다시 정정할 수 없습니다.`)) return;
    setBusy(true);
    try {
      const call=httpsCallable(functions,"correctTopUp");
      const {data}=await call({transactionId:credit.id,uid:user.id,amount:points,reason:reason.trim()});
      setMessage(data.alreadyProcessed ? "이미 반영된 정정입니다." : `${points.toLocaleString()}P를 회수했습니다.`);
      setRows(rows.filter(row=>row.id!==selected)); setSelected(""); setAmount(""); setReason("");
      await refreshUser(user.id);
    } catch(error) {setMessage(friendlyError(error));}
    finally {setBusy(false);}
  }
  return <>
    <button type="button" className="secondary" disabled={busy || disabled} onClick={load}>{user ? user.name+"님 " : ""}충전 내역 조회</button>
    {rows && (rows.length ? <form onSubmit={correct}>
      <label>원래 충전 거래<select required disabled={busy} value={selected} onChange={e=>{setSelected(e.target.value);setMessage("");setAmount("");setReason("");}}>
        <option value="">선택하세요</option>
        {rows.map(row=><option key={row.id} value={row.id}>{row.createdAt?.toDate().toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})} · {row.type==="topup"?"입금":"수동"} · {row.amount.toLocaleString()}P · {row.id.slice(-6)}</option>)}
      </select></label>
      {credit && <>
        <small style={{overflowWrap:"anywhere"}}>{credit.memo} · 거래 ID {credit.id}</small>
        <label>회수할 포인트<input inputMode="numeric" required disabled={busy} value={amount} onChange={e=>setAmount(e.target.value.replace(/\D/g,""))} /></label>
        <label>정정 사유<input required maxLength={80} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)} /></label>
        <button className="danger" disabled={busy || disabled}>포인트 회수</button>
      </>}
    </form> : <p>정정할 수 있는 충전이 없습니다.</p>)}
    {message && <p role="status" className="notice">{message}</p>}
  </>;
}

export function searchRecipients(users, term) {
  const query = term.trim().toLowerCase();
  if (!query) return [];
  const byNumber = /^\d+$/.test(query);
  const compareId = (a, b) => String(a.studentId || "").localeCompare(String(b.studentId || ""));
  return users.filter(user => byNumber
    ? /^\d{4}$/.test(user.studentId) && String(user.studentId).startsWith(query)
    : (user.name || "").toLowerCase().includes(query))
    .sort(byNumber ? compareId : (a, b) => a.name.localeCompare(b.name, "ko") || compareId(a, b));
}

function recipientLabel(user) {
  return `${user.studentId || "학번 없음"} · ${user.name || "이름 미등록"}`;
}

function RecipientPicker({ users, selected, onSelect, disabled, prefix = "recipient" }) {
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const list = useRef(null);
  const results = useMemo(() => searchRecipients(users, term), [users, term]);
  const expanded = open && !!term.trim() && !disabled;
  const active = expanded ? results[index] : null;
  useEffect(() => {
    if (active) list.current?.children[index]?.scrollIntoView({ block: "nearest" });
    else if (list.current) list.current.scrollTop = 0;
  }, [active, index]);

  function close() {
    setOpen(false);
    setIndex(-1);
  }
  function choose(user) {
    onSelect(user.id);
    setTerm("");
    close();
  }
  function handleKey(e) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") close();
    if (e.key === "Enter" && !selected) {
      e.preventDefault();
      if (active) choose(active);
      else if (results.length === 1) choose(results[0]);
      else setOpen(true);
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
      e.preventDefault();
      setOpen(true);
      setIndex(e.key === "ArrowDown" ? Math.min(index + 1, results.length - 1)
        : index < 0 ? results.length - 1 : Math.max(0, index - 1));
    }
  }

  return <div className="recipient-picker">
    <label htmlFor={prefix + "-search"}>{prefix === "correction" ? "정정 대상 학번 또는 이름 검색" : "학번 또는 이름 검색"}</label>
    <input id={prefix + "-search"} role="combobox" autoComplete="off"
      aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? prefix + "-options" : undefined}
      aria-activedescendant={active ? prefix + "-" + index : undefined}
      placeholder="예: 1101 또는 홍길동" disabled={disabled} required
      value={selected ? recipientLabel(selected) : term}
      onFocus={e => { if (selected) e.target.select(); else setOpen(true); }}
      onClick={e => { if (selected) e.currentTarget.select(); else setOpen(true); }}
      onBlur={close} onKeyDown={handleKey}
      onChange={e => {
        onSelect("");
        setTerm(e.target.value);
        setIndex(-1);
        setOpen(true);
      }} />
    {expanded && <div className="recipient-dropdown">
      <ul id={prefix + "-options"} role="listbox" aria-label={prefix === "correction" ? "정정 대상 검색 결과" : "충전 대상 검색 결과"} ref={list}>
        {results.map((user, i) => <li key={user.id} role="option" id={prefix + "-" + i}
          aria-selected={active === user} onMouseDown={e => e.preventDefault()} onClick={() => choose(user)}>
          <strong>{user.studentId || "학번 없음"}</strong> {user.name || "이름 미등록"}
        </li>)}
      </ul>
      {!results.length && <div role="status">일치하는 회원이 없습니다.</div>}
    </div>}
  </div>;
}

export function PointControl({ profile, config }) {
  const [form, setForm] = useState({ uid: "", amount: "", memo: "" }),
    [msg, setMsg] = useState("");
  const [lastCredit,setLastCredit] = useState("");
  const fullAccess = isAdmin1(profile);
  const manualLimit = 50000;
  const sending = useRef(false);
  const [submitting,setSubmitting] = useState(false);
  const { users, loading, reload, refreshUser } = useUserList(fullAccess, () => setMsg("계정 목록을 불러올 수 없습니다."));
  async function adjust(e) {
    e.preventDefault();
    if (sending.current) return;
    const amount = validAmount(form.amount);
    if (listLoading) return;
    if (amount > manualLimit) return setMsg("수동 충전은 한 번에 최대 " + won(manualLimit) + "까지 가능합니다.");
    if (!recipient || !amount) return setMsg("대상과 올바른 충전 금액을 입력하세요.");
    try {
      if (!window.confirm(`${recipientLabel(recipient)}에게 ${won(amount)}을 충전합니까?`)) return;
      if (!profile || config?.festivalEnded || !config?.topupEnabled) throw new Error("현재 포인트 충전이 중지되어 있습니다.");
      sending.current = true;
      setSubmitting(true);
      const memo = form.memo.trim().slice(0,80);
      const key = JSON.stringify(['pending-adjustment',profile.id,form.uid,amount,memo]);
      const operationId = sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key,operationId);
      await httpsCallable(functions, "adjustUserBalance")({uid:form.uid,amount,memo,operationId});
      sessionStorage.removeItem(key);
      if (fullAccess) void refreshUser(form.uid);
      setLastCredit(form.uid);
      setForm({ uid: "", amount: "", memo: "" });
      setMsg("포인트 조절을 기록했습니다.");
    } catch (e) { setMsg(friendlyError(e)); } finally { sending.current=false; setSubmitting(false); }
  }
  const eligible = useMemo(() => users.filter(u => u.status === "active" && !u.systemMerchant && canCreditRole(profile.role, u.role)), [users, profile.role]);
  const recipient = eligible.find(u => u.id === form.uid);
  const listLoading = loading;
  useActionProgress(listLoading || submitting, submitting ? "포인트를 충전하고 있어요" : "회원 목록을 불러오고 있어요");
  if (!fullAccess) return null;
  return <><section className="panel point-control"><h2>포인트 충전</h2><p>관리자는 일반회원·교사·부스 대표·관리자에게 충전할 수 있습니다. 모든 처리는 감사 로그에 남습니다.</p><form onSubmit={adjust}>
    <button type="button" className="secondary" onClick={() => {
      setMsg("");
      setLastCredit("");
      setForm(current => ({ ...current, uid: "" }));
      void reload();
    }} disabled={listLoading || submitting}><RefreshCw /> {listLoading ? "불러오는 중…" : "계정 목록 새로고침"}</button>
    <RecipientPicker users={eligible} selected={recipient} disabled={listLoading || submitting}
      onSelect={uid => { setLastCredit(""); setMsg(""); setForm(current => ({ ...current, uid })); }} />
    {fullAccess && recipient && <small>{roles[displayRole(recipient)] || recipient.role} · {won(recipient.balance)}</small>}
    <label>충전 금액 · 1회 최대 {won(manualLimit)}<input required inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, "") })} placeholder="예: 1000" /></label>
    <label>사유<input maxLength="80" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="예: 환전소 수기 정산" /></label>
    <button disabled={!recipient || listLoading || submitting || config.festivalEnded}>충전 확인 및 저장</button>
  </form>{msg && <p className="notice">{msg}</p>}</section>
  {fullAccess && <TopUpCorrection key={form.uid ? "selected-"+form.uid : "credit-"+lastCredit} users={eligible} initialUid={form.uid || lastCredit}
    disabled={listLoading || submitting} refreshUser={refreshUser} />}
  </>;
}

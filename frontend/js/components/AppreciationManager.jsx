import { useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { friendlyError } from "../domain";

export function AppreciationManager() {
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState(null);
  const [student, setStudent] = useState(null);
  const [amount, setAmount] = useState("1");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const quantity = Number(amount);
  const valid = /^[1-9]\d*$/.test(amount) && Number.isSafeInteger(quantity + (student?.count || 0));

  function reset() {
    setRows(null);
    setStudent(null);
    setMessage("");
    setAmount("1");
  }

  async function submit(event, action) {
    event.preventDefault();
    if (lock.current) return;
    const add = action === "add";
    if (add && (!student || !valid || !window.confirm(
      student.studentId + " " + student.name + " 학생에게 응모권 " + quantity + "장을 추가할까요?"
    ))) return;
    lock.current = true;
    setBusy(true);
    reset();
    try {
      const call = httpsCallable(functions, "manageAppreciation", { limitedUseAppCheckTokens:true });
      const { data } = await call(add
        ? { action, uid:student.uid, name:student.name, studentId:student.studentId, expected:student.count, quantity }
        : { action, term:term.trim() });
      if (add) setMessage(student.studentId + " " + student.name + " · " + quantity + "장 추가 완료 · 누적 " + data.count + "장");
      else setRows(data.students);
    } catch (error) {
      setMessage(friendlyError(error) + (add ? " 다시 검색해 누적 수량을 확인하세요." : ""));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <section className="panel">
    <h3>학생 검색</h3>
    <p className="hint">감사 표시용으로 누적하며 빙고 추첨과 별도로 관리합니다.</p>
    <form className="adm-search" onSubmit={e => submit(e, "search")}>
      <input type="search" aria-label="학번 또는 이름" placeholder="학번 또는 이름 전체" maxLength={30}
        disabled={busy} value={term} onChange={e => { reset(); setTerm(e.target.value); }} />
      <button disabled={busy || !term.trim()}>검색</button>
    </form>
    {busy && <p role="status">처리 중입니다…</p>}
    {message && <p className="notice" role="status">{message}</p>}
    {rows?.length === 0 && <p className="hint">일치하는 학생이 없습니다.</p>}
    {rows?.map(row => <button key={row.uid} className="plain" aria-pressed={student?.uid === row.uid}
      onClick={() => { setStudent(row); setAmount("1"); }}>
      {row.studentId} · {row.name} · 누적 {row.count}장
    </button>)}
    {student && <form onSubmit={e => submit(e, "add")}>
      <h3>{student.studentId} · {student.name}</h3>
      <label>추가 수량(장)<input type="text" inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} /></label>
      <p className="hint">{valid ? "현재 " + student.count + "장 → 추가 후 " + (student.count + quantity) + "장" : "1 이상의 정수를 입력하세요."}</p>
      <button disabled={!valid || busy}>응모권 추가</button>
    </form>}
  </section>;
}

import {useState} from "react";
import {BoothSearch,boothLabel} from "./BoothSearch";

export function BulkManagers({booths,users,busy,submit}) {
  const [id,setId] = useState("");
  const [assign,setAssign] = useState(true);
  const [ids,setIds] = useState([]);
  const [query,setQuery] = useState("");
  const options=booths.filter(b=>!b.archived && b.id!=="council-donate");
  const booth=options.find(b=>b.id===id);
  const current=booth?.managerUids||[];
  const candidates=users.filter(u=>current.includes(u.id)!==assign);
  const selected=candidates.filter(u=>ids.includes(u.id));
  const limit=assign ? Math.max(0,20-current.length) : 20;
  function reset(next) { setId(next); setIds([]); setQuery(""); }
  async function apply() {
    if (!selected.length || selected.length!==ids.length || selected.length>limit) return;
    const names=selected.map(u=>u.name+" · "+(u.studentId||"학번 없음"));
    if (!window.confirm([boothLabel(booth),selected.length+"명 담당 "+(assign?"지정":"해제")+"를 진행할까요?", ...names].join("\n"))) return;
    if (await submit(id,ids,assign)) reset(id);
  }
  return <details className="adm-manager-batch">
    <summary>부스 담당자 일괄 지정·해제</summary>
    <div className="adm-bulk">
      <BoothSearch booths={options} value={id} disabled={busy} onPick={reset} onEdit={()=>reset("")}/>
      {booth && <>
        <select aria-label="담당자 작업" value={assign?"add":"remove"} disabled={busy}
          onChange={e=>{setAssign(e.target.value==="add");reset(id);}}>
          <option value="add">담당자 추가</option><option value="remove">담당자 해제</option>
        </select>
        <p>현재 {current.length}/20명 · 선택 {ids.length}명</p>
        <input type="search" value={query} placeholder="활성 부스 대표 이름 또는 학번" aria-label="부스 대표 검색" onChange={e=>setQuery(e.target.value)} />
        <div className="adm-manager-options">
          {candidates.filter(u=>ids.includes(u.id) || [u.name,u.studentId].some(v=>String(v||"").includes(query.trim()))).map(u=>
            <label key={u.id}><input type="checkbox" disabled={busy || (!ids.includes(u.id) && ids.length>=limit)}
              checked={ids.includes(u.id)} onChange={e=>setIds(e.target.checked?[...ids,u.id]:ids.filter(v=>v!==u.id))}/>
              {u.name} · {u.studentId||"학번 없음"}</label>)}
          {!candidates.length && <p>작업 가능한 부스 대표가 없습니다.</p>}
        </div>
        <button type="button" disabled={busy || !ids.length || selected.length!==ids.length || ids.length>limit} onClick={apply}>
          {ids.length}명 일괄 {assign?"지정":"해제"}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={()=>reset(id)}>선택 초기화</button>
      </>}
    </div>
  </details>;
}

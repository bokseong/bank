import {useEffect,useState,useRef} from 'react';
import {httpsCallable} from 'firebase/functions';
import {auth,functions} from '../firebase';
import {isRootAdmin} from '../app/shared';
import {cell} from '../app/deposit-csv';
import {friendlyError} from '../domain';
import {codes,states,validCode,ticketPattern} from '../../../functions/bank/bs-codes.js';

const request=async incident=>(await httpsCallable(functions,'listActivityLogs')({incident})).data;
const kst=row=>row.atKst.slice(0,19).replace('T',' ');
const options=Object.entries(states).map(([key,text])=><option key={key} value={key}>{text}</option>);

function download(rows){
  const lines=[['문의 번호','오류 코드','위험 등급','발생 시각(KST)','기능','등급','HTTP','건수','상태','설명'],
    ...rows.map(r=>[r.ticket,r.code,'L'+r.level,kst(r),r.functionName,r.role,r.httpStatus,r.count,states[r.status],codes[r.code.slice(3)][1]])];
  const csv=lines.map(line=>line.map(v=>cell(v??'-')).join(',')).join('\r\n');
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
  link.download='복성페이_오류문의.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export default function ErrorAdmin(){
  const [query,setQuery]=useState(()=>new URLSearchParams(location.search).get('ticket')||'');
  const [status,setStatus]=useState('');
  const [rows,setRows]=useState([]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [muted,setMuted]=useState(null);
  const running=useRef(false);
  async function run(payload){
    if(running.current)return;
    running.current=true;
    setBusy(true);
    setMessage('');
    if(payload.action==='list')setRows([]);
    try{
      const result=await request(payload);
      if(payload.action==='policy')setMuted(result.muted);
      else if(payload.action==='update'){
        setRows(list=>list.map(row=>row.ticket===payload.ticket?result.rows[0]:row));
        setMessage('상태를 저장했습니다.');
      }else{
        setRows(result.rows);
        if(!result.rows.length)setMessage('해당하는 문의가 없습니다.');
      }
    }catch(e){setMessage(friendlyError(e,e.code==='functions/internal'?'SYS-71':undefined));}
    finally{setBusy(false);running.current=false;}
  }
  function search(){
    const text=query.trim().toUpperCase().replace(/^BS-/,'');
    const ticket=text.replace(/^(.{4})(.{4})$/,'$1-$2');
    if(!text)return run({action:'list',...(status&&{status})});
    if(ticketPattern.test(ticket))return run({action:'list',ticket});
    if(validCode(text))return run({action:'list',code:text});
    setRows([]);
    setMessage('문의 번호 또는 오류 코드 형식을 확인하세요.');
  }
  useEffect(()=>{
    search();
    let live=true;
    const user=auth.currentUser;
    isRootAdmin(user).then(async root=>{
      if(!root||!live||auth.currentUser!==user)return;
      const policy=await request({action:'policy'});
      if(live)setMuted(policy.muted);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[]);
  return <section style={{display:'grid',gap:16,gridTemplateColumns:'minmax(0,1fr)',overflowWrap:'anywhere'}}>
    <form className="panel" style={{display:'grid',gap:12,padding:16}} onSubmit={e=>{e.preventDefault();search();}}>
      <label style={{margin:0}}>문의 번호 또는 오류 코드<input placeholder="K7M3-8X2P 또는 BS-PAY-90" maxLength={16} disabled={busy}
        value={query} onChange={e=>{setQuery(e.target.value);setStatus('');}} /></label>
      <label style={{margin:0}}>처리 상태<select value={status} disabled={busy||!!query.trim()} onChange={e=>setStatus(e.target.value)}>
        <option value="">전체 상태</option>{options}</select></label>
      <button disabled={busy}>{busy?'처리 중…':'조회'}</button>
    </form>
    <div role="status">{message||(!busy&&'최근 '+rows.length+'건 · 최대 50건')}</div>
    {rows.map(row=>{
      const [,title,hint]=codes[row.code.slice(3)];
      return <article className="panel" key={row.ticket}>
        <strong>{row.code} (L{row.level})</strong>
        <h3>{title}</h3>
        <p>{hint}</p>
        <b>문의 번호 {row.ticket}</b>
        <p className="hint">{kst(row)} KST · {row.count}건<br/>{row.functionName} · {row.role||'등급 미확인'}{row.httpStatus&&' · HTTP '+row.httpStatus}</p>
        <label>처리 상태 변경<select value={row.status} disabled={busy} onChange={e=>run({action:'update',ticket:row.ticket,status:e.target.value})}>{options}</select></label>
      </article>;
    })}
    {!!rows.length&&<button className="secondary" disabled={busy} onClick={()=>download(rows)}>조회 결과 CSV 저장</button>}
    {typeof muted==='boolean'&&<button className="secondary" disabled={busy} onClick={()=>run({action:'policy',muted:!muted})}>
      L2·L3 오류 알림 {muted?'켜기':'끄기'} (기존 운영 알림 제외)</button>}
  </section>;
}

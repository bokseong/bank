import {useState,useRef,useEffect} from 'react';
import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase';
import {friendlyError} from '../domain';
import {kst,recordCsv,reports} from '../app/record-csv';

export function RecordDownload(){
  const [report,choose]=useState('all'), [from,start]=useState(''), [to,end]=useState('');
  const [busy,setBusy]=useState(false), [message,show]=useState('');
  const current=useRef(null);
  useEffect(()=>()=>{current.current?.abort();current.current=null;},[]);
  async function download(event){
    event.preventDefault();
    if(current.current) return;
    if(from && to && from>to) return show('종료일을 시작일과 같거나 늦게 선택하세요.');
    const controller=new AbortController();
    current.current=controller;
    setBusy(true);
    show('기록을 조회하고 있습니다…');
    try {
      const call=httpsCallable(functions,'listActivityLogs');
      const {blob,count}=await recordCsv({report,from,to},async options=>(await call(options)).data,
        (total,n)=>show(total+'건 조회 · '+n+'건 선택됨'),controller.signal);
      if(!count) return show('선택한 조건에 해당하는 기록이 없습니다.');
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url;
      link.download=['복성페이',reports[report][0],from||'처음',to||kst(Date.now()).slice(0,10)].join('_')+'.csv';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      show(count.toLocaleString('ko-KR')+'건의 CSV 다운로드를 요청했습니다.');
    } catch(error) {
      if(current.current) show(controller.signal.aborted?'다운로드를 취소했습니다.':friendlyError(error));
    } finally {
      if(current.current){current.current=null;setBusy(false);}
    }
  }
  return <form className="panel admin-settings" onSubmit={download} onChange={()=>show('')}>
    <label>기록 종류<select disabled={busy} value={report} onChange={e=>choose(e.target.value)}>
      {Object.entries(reports).map(([key,[label]])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    {report==='all' && <p className="hint">운영 설정, 거래, 예약 감사 로그와 결제·환불 로그를 한 파일로 받습니다. 같은 거래가 여러 로그에 남을 수 있습니다. 금액 집계에는 거래 원장을 사용하세요.</p>}
    <label>시작일<input type="date" disabled={busy} value={from} onChange={e=>start(e.target.value)}/></label>
    <label>종료일<input type="date" disabled={busy} value={to} min={from} onChange={e=>end(e.target.value)}/></label>
    <p className="hint">한국 시각 기준으로 종료일을 포함합니다. 날짜를 비우면 전체 기간을 조회합니다.</p>
    <p className="hint">이름과 UID가 포함될 수 있습니다. 운영 담당자만 파일을 보관하고 사용 후 삭제하세요. 내려받기 이력은 감사 로그에 남습니다.</p>
    <button type="submit" disabled={busy}>{busy?'CSV 준비 중…':'CSV 다운로드'}</button>
    {busy && <button type="button" className="secondary" onClick={()=>current.current?.abort()}>취소</button>}
    <p role="status">{message}</p>
  </form>;
}

import { StudentIdInput } from "./StudentIdInput";
import {useState,useRef,useEffect} from 'react';
import {httpsCallable} from '../app/deviceCall';
import {EmailAuthProvider,initializeRecaptchaConfig,reauthenticateWithCredential,reauthenticateWithPopup} from 'firebase/auth';
import {auth,functions} from '../firebase';
import {googleProvider,githubProvider,isRootAdmin} from '../app/shared';
import {checkPassword} from '../../public/password-defense.js';
import {friendlyError} from '../domain';
import {kst,recordCsv,reports} from '../app/record-csv';

const downloadTypes=['all','ledger','combined','cloud'];
const request=async data=>(await httpsCallable(functions,'listActivityLogs')({...data,exportPage:true})).data;
async function verify(user,method,password){
  if(method==='password'){
    await Promise.all([checkPassword(functions,httpsCallable,user.email,password),initializeRecaptchaConfig(auth).catch(()=>{})]);
    await reauthenticateWithCredential(user,EmailAuthProvider.credential(user.email,password));
  }else if(['google.com','github.com'].includes(method)){
    await reauthenticateWithPopup(user,method==='google.com'?googleProvider:githubProvider);
  }else throw new Error('연결된 로그인 수단을 확인하세요.');
  if(auth.currentUser?.uid!==user.uid) throw new Error('로그인 계정이 변경됐습니다.');
  await user.getIdToken(true);
}

const number=n=>n.toLocaleString('ko-KR');
function Preview({result,report}){
  const {count,cutoff,total:t,preview}=result;
  const ledger=reports[report][1][0]==='ledger';
  return <section>
    <h3>내려받기 전 확인</h3>
    <p>{kst(cutoff)} KST 기준 · 원본 {number(count+result.excluded)}건 · 내보내기 {number(count)}건</p>
    {result.excluded>0 && <p>푸시 발송 영수증 {number(result.excluded)}건 제외</p>}
    {ledger && report!=='credits' && <p>선택한 내역의 결제액 {number(t.gross)}P · 환불·취소 {number(t.refund)}P · 순매출 <strong>{number(t.gross-t.refund)}P</strong></p>}
    {['ledger','credits'].includes(report) && <p>계좌 입금 {number(t.cash)}원 · 추가 지급 {number(t.bonus)}P · 지급 {number(t.credit)}P · 회수 {number(t.recovered)}P · 순지급 {number(t.credit-t.recovered)}P</p>}
    {t.missing>0 && <p className="error">입금액 미기록 {t.missing}건은 계좌 입금 합계에서 제외했습니다.</p>}
    <p className="hint">{report==='access'?'시각 · 등급 · 로그인 방식':report==='cloud'?'시각 · 서비스 · 심각도 · HTTP 상태':'시각 · 분류 · 행위 · 금액(P)'}</p>
    {preview.map((fields,i)=><p key={i} className="hint">{fields.map(x=>x??'—').join(' · ')}</p>)}
  </section>;
}

export function RecordDownload(){
  const [options,setOptions]=useState({report:'all',from:'',to:'',studentId:'',boothId:'',minimal:false});
  const {report,from,to,studentId,boothId,minimal}=options;
  const [busy,setBusy]=useState(false),[message,show]=useState(''),[job,setJob]=useState(null);
  const [password,setPassword]=useState(''), active=useRef(null), mounted=useRef(true);
  const [root,setRoot]=useState(false);
  useEffect(()=>{
    let live=true;
    const user=auth.currentUser;
    isRootAdmin(user).then(ok=>{if(live && auth.currentUser===user)setRoot(ok);}).catch(()=>{});
    return ()=>{live=false;};
  },[]);
  const method=auth.currentUser?.providerData[0]?.providerId;
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;active.current?.abort();};
  },[]);
  function change(key,value){
    setOptions({...options,[key]:value,...(key==='report'?{
      studentId:'',boothId:'',includeTechnical:false,minimal:value==='cloud'||minimal
    }:{})});
    show('');
  }
  async function reset(){
    setBusy(true);
    try{ if(job) await request({step:'cancelled',id:job.id});show(''); }
    catch(error){show(friendlyError(error));}
    finally{setJob(null);setBusy(false);setPassword('');}
  }
  async function submit(event){
    event.preventDefault();
    if(active.current||busy)return;
    if(from && to && from>to) return show('종료일을 확인하세요.');
    const controller=new AbortController();
    active.current=controller;
    setBusy(true);show('');
    try{
      if(!job){
        const {id}=await request({step:'begin',...options});
        if(!id) throw new Error('다운로드 서버를 업데이트하세요.');
        if(!mounted.current) return request({step:'cancelled',id});
        setJob({id,uid:auth.currentUser.uid});
      }else if(!job.result){
        const user=auth.currentUser;
        if(!user||user.uid!==job.uid) throw new Error('다시 로그인하세요.');
        setPassword('');
        await verify(user,method,password);
        const result=await recordCsv({...options,id:job.id},request,n=>show(number(n)+'건 조회 중…'),controller.signal);
        if(!result.count){setJob(null);return show(result.excluded ? '푸시 발송 영수증 '+number(result.excluded)+'건 제외 · 내보낼 기록이 없습니다.' : '선택한 조건에 해당하는 기록이 없습니다.');}
        setJob({...job,result});show('');
      }else{
        if(auth.currentUser?.uid!==job.uid) throw new Error('다시 로그인하세요.');
        const {ok}=await request({step:'download',id:job.id});
        if(!ok||!mounted.current) return;
        const url=URL.createObjectURL(job.result.blob);
        const link=document.createElement('a');
        link.href=url;
        link.download=['복성페이',reports[report][0],from||'처음',to||kst(job.result.cutoff).slice(0,10),report==='cloud'?'HTTP':minimal?'최소화':'상세'].join('_')+'.csv';
        document.body.append(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),60000);
        setJob(null);show('CSV 다운로드를 요청했습니다.');
      }
    }catch(error){
      const cancelled=controller.signal.aborted;
      if(job) await request({step:cancelled?'cancelled':'failed',id:job.id}).catch(()=>{});
      if(mounted.current){setJob(null);show(cancelled?'조회가 취소됐습니다.':friendlyError(error));}
    }finally{active.current=null;if(mounted.current)setBusy(false);}
  }

  const locked=busy||!!job;
  return <form className="panel admin-settings" onSubmit={submit}>
    <label>기록 종류<select disabled={locked} value={report==='access'?'all':report} onChange={e=>change('report',e.target.value)}>
      {downloadTypes.filter(key=>key!=='cloud'||root).map(key=><option key={key} value={key}>{reports[key][0]}</option>)}
    </select></label>
    {['all','access'].includes(report) && <label className="switch-row">
      <b>접속 기록만 다운로드</b>
      <input type="checkbox" checked={report==='access'} disabled={locked}
        onChange={e=>change('report',e.target.checked?'access':'all')}/>
    </label>}
    {report==='access' && <p className="hint">재접속·새로고침을 포함한 인증 회원의 접속 기록입니다. 같은 회원도 여러 건으로 집계됩니다.</p>}
    {report==='all' && <p className="hint">접속 기록, 운영·거래·예약 감사 로그와 결제·환불 로그를 포함합니다. 한 거래가 여러 로그에 남을 수 있습니다. 매출 집계는 서버 기록을 사용하세요.</p>}
    {report==='ledger' && <p className="hint">Firestore 거래 원장에서 결제·충전·환불·정정 내역을 조회합니다.</p>}
    {report==='combined' && <p className="hint">RTDB 로그와 Firestore 원장을 시각순으로 합칩니다. 한 거래가 여러 행에 표시될 수 있어 합계는 원장만 사용합니다.</p>}
    {report==='cloud' && <p className="hint">Functions·Cloud Run의 시각·서비스·심각도와 HTTP 메서드·경로·상태·소요 시간·IP를 내려받습니다. 본문과 URL 쿼리는 제외됩니다. 시작일을 비우면 조회 종료 시점부터 최근 24시간을 조회합니다.</p>}
    <label>시작일<input type="date" disabled={locked} value={from} onChange={e=>change('from',e.target.value)}/></label>
    <label>종료일<input type="date" disabled={locked} value={to} min={from} onChange={e=>change('to',e.target.value)}/></label>
    <p className="hint">한국 시각 기준으로 종료일을 포함합니다.</p>
    {report!=='cloud' && <>
    <label>학번 (선택)<StudentIdInput disabled={locked} value={studentId} onChange={id=>change('studentId',id)} /></label>
    {report!=='access' && <label>부스 ID (선택)<input disabled={locked} placeholder="예시 booth-3124 또는 council" maxLength={128} value={boothId} onChange={e=>change('boothId',e.target.value.trim())}/></label>}
    <p className="hint">빈 조건은 전체를 조회합니다. 학번과 부스는 현재 연결 기준이며 식별 정보가 없는 기록은 필터에서 제외됩니다.</p>
    {!['ledger','access'].includes(report) && <label className="switch-row"><b>기술 기록 포함 (푸시 발송 영수증)</b>
      <input type="checkbox" checked={!!options.includeTechnical} disabled={locked} onChange={e=>change('includeTechnical',e.target.checked)}/>
    </label>}
    <label className="switch-row"><b>개인정보 최소화 (선택)</b><input type="checkbox" checked={minimal} disabled={locked} onChange={e=>change('minimal',e.target.checked)}/></label>
    <p className="hint">{minimal?'이름·이메일·IP·사용자 UID·거래 식별자·메모·문서 경로와 변경 상세를 제외합니다.':'접속자 이름·이메일·UID·IP가 포함될 수 있습니다. 부정 이용 조사에만 사용하세요. 2026년 축제 기록의 사본은 12월 31일에, 초기화 후 수집한 기록의 사본은 조사 목적을 달성하면 지체 없이 파기하세요.'} 조회 조건과 처리 상태는 감사 로그에 남습니다.</p>
    </>}
    {job && !job.result && <p>5분 안에 기존 로그인 방식으로 본인 인증을 진행하세요.</p>}
    {job && !job.result && method==='password' && <label>현재 비밀번호<input type="password" autoComplete="current-password" required disabled={busy} value={password} onChange={e=>setPassword(e.target.value)}/></label>}
    {job?.result && <Preview result={job.result} report={report}/>}
    <button type="submit" disabled={busy}>{busy?'처리 중…':!job?'조회 조건 확인':job.result?'CSV 다운로드':'본인 인증 후 미리보기'}</button>
    {job && <button type="button" className="secondary" disabled={busy&&!!job.result} onClick={()=>busy?active.current?.abort():reset()}>{busy?'조회 취소':'조건 다시 선택'}</button>}
    <p role="status">{message}</p>
  </form>;
}

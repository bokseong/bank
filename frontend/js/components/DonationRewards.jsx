import {useEffect,useState} from 'react';
import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase';
import {friendlyError} from '../domain';

const call=data=>httpsCallable(functions,'manageAppreciation',{limitedUseAppCheckTokens:true})(data);
export function DonationFund() {
  const [report,setReport]=useState(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let live=true;
    call({action:'donationFund'}).then(({data})=>{if(live)setReport(data);})
      .catch(e=>{if(live)setError(friendlyError(e));});
    return ()=>{live=false;};
  },[refresh]);
  const loading=!report && !error;
  return <section className="panel">
    <p>현장 QR로 받은 포인트를 집계합니다. 현금 기부는 이 합계에서 제외됩니다.</p>
    {report && <><h3>순기부금 {report.net.toLocaleString()}P</h3>
      <p>누적 기부 {report.gross.toLocaleString()}P · {report.count.toLocaleString()}건</p>
      <p>환불 {report.refunds.toLocaleString()}P · {report.refundCount.toLocaleString()}건</p></>}
    {loading && <p role="status">기부금을 조회하고 있습니다.</p>}
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={loading} onClick={()=>{setError('');setReport(null);setRefresh(i=>i+1);}}>새로고침</button>
  </section>;
}
export function DonationRewards() {
  const [unit,setUnit]=useState(''),[qty,setQty]=useState(''),[version,setVersion]=useState(null);
  const [msg,setMsg]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    let live=true;
    call({action:'donationSettings'}).then(({data:{rule}})=>{
      if(live){setUnit(String(rule?.unit ?? ''));setQty(String(rule?.quantity ?? ''));setVersion(rule?.version || 0);}
    }).catch(e=>{if(live)setMsg(friendlyError(e));});
    return ()=>{live=false;};
  },[]);
  async function save(e){
    e.preventDefault();if(busy || version===null)return;
    setBusy(true);setMsg('');
    try{
      const {data}=await call({action:'saveDonationSettings',boothId:'council-donate',unit:Number(unit),quantity:Number(qty),version});
      setVersion(data.rule.version);setMsg('기부 응모권 지급 기준을 저장했습니다.');
    }catch(err){setMsg(friendlyError(err));}finally{setBusy(false);}
  }
  return <form className="panel" onSubmit={save}>
    <p>QR로 기부한 포인트가 단위 금액에 도달할 때마다 응모권을 지급합니다. 남은 포인트는 다음 기부로 이월합니다. 변경한 기준은 다음 기부부터 적용됩니다.</p>
    <label>단위 금액(P)<input required type="number" min="1" step="1" value={unit} onChange={e=>setUnit(e.target.value)} /></label>
    <label>단위 금액당 응모권(장)<input required type="number" min="1" step="1" value={qty} onChange={e=>setQty(e.target.value)} /></label>
    <button disabled={version===null || busy}>지급 기준 저장</button>
    {msg && <p role="status">{msg}</p>}
  </form>;
}

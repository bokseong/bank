import {useEffect,useState} from 'react';
import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase';
import {friendlyError} from '../domain';

const call=data=>httpsCallable(functions,'manageAppreciation',{limitedUseAppCheckTokens:true})(data);
export function DonationRewards() {
  const [unit,setUnit]=useState(''),[qty,setQty]=useState(''),[version,setVersion]=useState(null);
  const [booths,setBooths]=useState([]),[boothId,setBoothId]=useState('');
  const [msg,setMsg]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    let live=true;
    call({action:'donationSettings'}).then(({data:{rule,booths}})=>{
      if(live){setBooths(booths);setBoothId(rule?.boothId || '');setUnit(String(rule?.unit ?? ''));setQty(String(rule?.quantity ?? ''));setVersion(rule?.version || 0);}
    }).catch(e=>{if(live)setMsg(friendlyError(e));});
    return ()=>{live=false;};
  },[]);
  async function save(e){
    e.preventDefault();if(busy || version===null)return;
    setBusy(true);setMsg('');
    try{
      const {data}=await call({action:'saveDonationSettings',boothId,unit:Number(unit),quantity:Number(qty),version});
      setVersion(data.rule.version);setMsg('기부 응모권 지급 기준을 저장했습니다.');
    }catch(err){setMsg(friendlyError(err));}finally{setBusy(false);}
  }
  return <form className="panel" onSubmit={save}>
    <p>QR로 기부한 포인트가 단위 금액에 도달할 때마다 응모권을 지급합니다. 남은 포인트는 다음 기부로 이월합니다. 변경한 기준은 다음 기부부터 적용됩니다.</p>
    <label>기부금을 받을 부스<select required value={boothId} onChange={e=>setBoothId(e.target.value)}>
      <option value="">부스 선택</option>{booths.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
    </select></label>
    <label>단위 금액(P)<input required type="number" min="1" step="1" value={unit} onChange={e=>setUnit(e.target.value)} /></label>
    <label>단위 금액당 응모권(장)<input required type="number" min="1" step="1" value={qty} onChange={e=>setQty(e.target.value)} /></label>
    <button disabled={version===null || busy}>지급 기준 저장</button>
    {msg && <p role="status">{msg}</p>}
  </form>;
}

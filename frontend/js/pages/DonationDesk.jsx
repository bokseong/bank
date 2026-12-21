import {useEffect,useRef,useState} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase';
import {friendlyError} from '../domain';
import {donationUrl} from '../app/donationQr';
import {useServerTimer} from '../app/serverTime';

export function DonationDesk({profile}) {
  const [booths,setBooths]=useState(null), [id,setId]=useState('');
  const [qr,setQr]=useState(null), [message,setMessage]=useState(''), [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const now=useServerTimer(Boolean(qr));
  const showing=Boolean(qr && !qr.used && qr.expiresAt>now);
  const token=qr?.token;
  useEffect(()=>{
    if(!showing)return;
    let live=true,reading=false;
    async function check(){
      if(reading || document.hidden)return;
      reading=true;
      try{
        const {data}=await httpsCallable(functions,'festivalDesk')({action:'donationState',boothId:id,token});
        if(live && data.status!=='open')setQr(old=>old?.token===token ? {...old,used:true} : old);
      }catch{/* The QR remains bounded by its server expiry. */}
      finally{reading=false;}
    }
    const timer=setInterval(check,5000);
    document.addEventListener('visibilitychange',check);
    return ()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[id,token,showing]);
  useEffect(()=>{
    let live=true;
    httpsCallable(functions,'listManagedFestivalBooths')({}).then(({data})=>{
      if (!live) return;
      const rows=data.booths.filter(b=>b.donationQrEligible &&
        (!profile.boothSession || profile.boothSession.boothId===b.id));
      setBooths(rows);
      const requested=new URLSearchParams(location.search).get('booth');
      setId(rows.find(b=>b.id===requested)?.id || rows[0]?.id || '');
    }).catch(e=>{if(live)setMessage(friendlyError(e));});
    return ()=>{live=false;};
  },[profile.id,profile.boothSession?.boothId]);
  async function issue(){
    if(!id || lock.current)return;
    lock.current=true;setBusy(true);setMessage('');
    try {
      const {data}=await httpsCallable(functions,'festivalDesk')({action:'donationIssue',boothId:id,previous:qr?.token || null});
      setQr(data);
    } catch(e){setMessage(friendlyError(e));}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className="panel">
    <h2>현장 기부 QR</h2>
    {booths===null && !message && <p role="status">기부 부스를 확인하고 있습니다.</p>}
    {booths?.length===0 && <p>담당하는 기부 부스가 없습니다. 1급 관리자가 ‘기부 응모권 지급 기준’에서 부스를 지정할 수 있습니다.</p>}
    {booths?.length>1 && <label>기부 부스<select value={id} disabled={busy} onChange={e=>{setId(e.target.value);setQr(null);setMessage('');}}>
      {booths.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
    {id && <><p>{booths.find(b=>b.id===id)?.name} · 기부자가 이 QR을 스캔한 뒤 금액을 입력합니다.</p>
      {qr?.used && <p role="status">사용된 QR입니다. 다음 기부자를 위해 새로 발급하세요.</p>}
      {showing ? <div className="invoice">
        <QRCodeSVG size={216} level="M" marginSize={4} value={donationUrl(id,qr.token)} title="현장 기부 QR" />
        <p>1회용 · 남은 시간 {Math.ceil((qr.expiresAt-now)/1000)}초</p>
        <button type="button" disabled={busy} onClick={issue}>다음 기부자용 QR 발급</button>
      </div> : <button type="button" disabled={busy} onClick={issue}>{qr?'새 기부 QR 발급':'기부 QR 발급'}</button>}
    </>}
    {message && <p role="alert">{message}</p>}
  </section>;
}

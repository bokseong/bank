import {useEffect,useRef,useState} from 'react';
import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase';
import {friendlyError} from '../domain';
import {base} from '../app/shared';
import {useServerTimer} from '../app/serverTime';
import {useActionProgress} from '../app/useActionProgress';
import {PaymentCode} from '../components/PaymentSecurity';
import {authorize} from '../app/accountSecurity';
import {trackPayment,paymentUnclear} from '../app/paymentRecovery';

export function DonationForm({qr,profile,config,refreshBalance}) {
  const [info,setInfo]=useState(null),[amount,setAmount]=useState(''),[code,setCode]=useState('');
  const [busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[receipt,setReceipt]=useState(null),[reload,setReload]=useState(0);
  const locked=useRef(false);
  const now=useServerTimer(Boolean(info && !receipt));
  const method=profile.paymentSecurity?.method || 'none';
  useActionProgress(busy,'기부를 처리하고 있어요');
  useEffect(()=>{
    let live=true;
    httpsCallable(functions,'festivalDesk')({action:'donationInspect',...qr}).then(({data})=>{
      if(!live)return;
      if(data.receipt)setReceipt(data.receipt);else setInfo(data);
    }).catch(e=>{if(live)setMsg(friendlyError(e));});
    return ()=>{live=false;};
  },[qr.boothId,qr.token,reload]);
  const value=Number(amount);
  const valid=info && Number.isSafeInteger(value) && value>=info.min && value<=info.max;
  const tickets=valid ? Math.floor((info.carry+value)/info.unit)*info.quantity : 0;
  async function donate(e){
    e.preventDefault();
    if(locked.current || !valid || now>=info.expiresAt || !window.confirm(info.boothName+'에 '+value.toLocaleString()+'P를 기부할까요?\n이번 지급 응모권: '+tickets+'장\n기부 완료 후에는 환불하거나 취소할 수 없습니다.'))return;
    locked.current=true;setBusy(true);setMsg('');
    const orderId='donation-'+qr.token;
    let submitted=false;
    try{
      const proof=await authorize(method,'bank/checkout/orders/'+orderId,value,code);
      setCode('');trackPayment(profile.id,'qr',orderId);submitted=true;
      const {data}=await httpsCallable(functions,'processOrderPayment',{limitedUseAppCheckTokens:true})({
        action:'donate',...qr,amount:value,version:info.version,expectedCarry:info.carry,acceptedNoRefund:true,...proof});
      trackPayment(profile.id,'qr',orderId,false);setReceipt(data);void refreshBalance?.();
    }catch(err){
      if(submitted && !paymentUnclear(err))trackPayment(profile.id,'qr',orderId,false);
      setMsg(submitted && paymentUnclear(err)?'기부 결과를 확인하고 있습니다. 거래 내역도 확인해 주세요.':friendlyError(err));
      if(submitted){setInfo(null);setReload(n=>n+1);}
    }finally{locked.current=false;setBusy(false);}
  }
  return <section className="panel pay"><h2>현장 포인트 기부</h2>
    {receipt ? <div className="invoice" role="status"><h3>{receipt.amount.toLocaleString()}P 기부 {receipt.refunded?'환불 완료':'완료'}</h3>
      {receipt.donationNo && <p>기부 번호 <strong>{receipt.donationNo}</strong></p>}
      {!receipt.refunded && <p>이번 지급 {receipt.tickets}장 · 다음 기부로 이월 {receipt.carry.toLocaleString()}P</p>}
      <a href={base+'history.html'}>거래 내역</a></div> : info ? <form className="invoice" onSubmit={donate}>
      <h3>{info.boothName}</h3><label>얼마를 기부할까요? (P)<input required type="number" inputMode="numeric" min={info.min} max={info.max} step="1"
        disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)} /></label>
      <p>{info.unit.toLocaleString()}P당 응모권 {info.quantity}장 · 이전 이월 {info.carry.toLocaleString()}P</p>
      {valid && <p>이번 지급 {tickets}장 · 기부 후 이월 {((info.carry+value)%info.unit).toLocaleString()}P</p>}
      <PaymentCode method={method} code={code} onCode={setCode} />
      <p><strong>기부 완료 후에는 환불하거나 취소할 수 없습니다.</strong></p>
      <button disabled={busy || !valid || config.festivalEnded || !config.paymentsEnabled || now>=info.expiresAt}>{now>=info.expiresAt?'만료된 QR':'기부하기'}</button>
    </form> : !msg && <p role="status">기부 QR을 확인하고 있습니다.</p>}
    {msg && !receipt && <p role="alert">{msg}</p>}
  </section>;
}

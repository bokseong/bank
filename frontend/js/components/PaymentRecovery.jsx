import {useEffect,useState} from 'react';
import {httpsCallable} from 'firebase/functions';
import {auth,functions} from '../firebase';
import {base} from '../app/shared';
import {outstandingPayments,recoverPayments} from '../app/paymentRecovery';

export function PaymentRecovery({uid}){
  const [status,setStatus]=useState(null);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let live=true,busy=false,timer,attempt=0;
    async function read(kind,id){
      if(auth.currentUser?.uid!==uid)return;
      if(kind==='council'){
        const {data}=await httpsCallable(functions,'getReservationCheckout')({checkoutId:id});
        return data.checkout.status;
      }
      const {db,doc,getDocFromServer}=await import('../firestoreClient');
      if (!live || auth.currentUser?.uid!==uid) return;
      const order=await getDocFromServer(doc(db,'bank/checkout/orders',id));
      if(order.get('payerUid')===uid)return order.get('status');
    }
    async function check(){
      if(!live||busy||document.hidden||!outstandingPayments(uid).length)return;
      busy=true;
      const result=await recoverPayments(uid,read);
      busy=false;
      if(!live||auth.currentUser?.uid!==uid)return;
      setStatus(old=>({...result,paid:(old?.paid||0)+result.paid,closed:(old?.closed||0)+result.closed}));
      if(result.unknown && attempt<4) timer=setTimeout(check,3000*2**attempt++ + Math.random()*900);
    }
    function resume(){
      if(busy || document.hidden)return;
      clearTimeout(timer);timer=setTimeout(check,400+Math.random()*1500);
    }
    window.addEventListener('online',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('storage',resume);
    window.addEventListener('festival-payment',resume);
    document.addEventListener('visibilitychange',resume);
    void check();
    return ()=>{live=false;clearTimeout(timer);
      window.removeEventListener('online',resume);window.removeEventListener('pageshow',resume);
      window.removeEventListener('storage',resume);window.removeEventListener('festival-payment',resume);
      document.removeEventListener('visibilitychange',resume);};
  },[uid,retry]);
  if(!status)return null;
  return <section className="panel" role="status">
    {status.paid>0 && <p>결제 완료 {status.paid}건을 확인했습니다.</p>}
    {status.closed>0 && <p>만료·취소·환불된 주문 {status.closed}건이 있습니다.</p>}
    {status.unknown>0 && <><p>결제 결과 {status.unknown}건을 확인 중입니다. 확인 전에는 새 QR로 다시 결제하지 마세요.</p>
      <button className="secondary" onClick={()=>setRetry(n=>n+1)}>결과 다시 확인</button></>}
    <a href={base+'history.html'}>거래 내역 확인</a>
  </section>;
}

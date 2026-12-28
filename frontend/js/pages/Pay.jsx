import {trackPayment,paymentUnclear} from '../app/paymentRecovery';
import { useActionProgress } from "../app/useActionProgress";
import { serverTime, syncClock, useServerTimer } from "../app/serverTime";
import { doc, getDocFromServer, Timestamp } from "firebase/firestore";
import {httpsCallable} from '../app/deviceCall';
import { PaymentCode } from '../components/PaymentSecurity';
import { PasskeyHelp } from '../components/PasskeyHelp';
import { authorize } from '../app/accountSecurity';
import { Camera, QrCode } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { base } from "../app/shared";
import { settleQrOrder, parseOrderQr } from "../qr";
import {donationUrl,parseDonationQr} from '../app/donationQr';
import {DonationForm} from './DonationForm';
import { Scanner } from "../components/Scanner";
import { friendlyError, won } from "../domain";
import { functions } from "../firebase";
import { db } from "../firestoreClient";

export function Pay(props) {
  const [href,setHref]=useState(location.href);
  useEffect(()=>{
    const changed=()=>setHref(location.href);
    window.addEventListener('hashchange',changed);
    return ()=>window.removeEventListener('hashchange',changed);
  },[]);
  const qr=parseDonationQr(href);
  return qr ? <DonationForm key={qr.token} qr={qr} {...props}/> : <OrderPay {...props}/>;
}

function OrderPay({ profile, config, refreshBalance }) {
  const [invoice, setInvoice] = useState(null),
    [reservationCheckout, setReservationCheckout] = useState(null),
    [scanning, setScanning] = useState(false),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  const candidate = new URLSearchParams(location.search);
  const councilId = !["externalCheckout","orderId","shopId"].some(key=>candidate.has(key)) && candidate.get("checkout");
  const [checking,setChecking] = useState(Boolean(councilId));
  const [uncertain,setUncertain] = useState(false);
  const pending = useRef(false);
  const [code,setCode] = useState('');
  const method = profile.paymentSecurity?.method || 'none';
  useEffect(()=>setCode(''),[invoice?.id,reservationCheckout?.id,method]);
  useActionProgress(busy || checking, checking || (!invoice && !reservationCheckout) ? "결제 정보를 확인하고 있어요" : "결제 요청을 처리하고 있어요");

  async function checkCheckout(afterPayment=false, failure) {
    if (!councilId || pending.current) return;
    pending.current=true;
    setChecking(true);
    setMsg("");
    try {
      const {data} = await httpsCallable(functions,"getReservationCheckout")({checkoutId:councilId});
      setReservationCheckout(data.checkout);
      setUncertain(false);
      if(afterPayment && paymentUnclear(failure) && data.checkout.status==="pending")
        setMsg(friendlyError(failure,"PAY-90"));
    } catch (error) {
      if(error.details?.reason==="expired") {
        setReservationCheckout({id:councilId,status:"expired"});
        setUncertain(false);
      } else {
        setUncertain(true);
        setMsg(afterPayment && paymentUnclear(failure)?friendlyError(failure,"PAY-90"):friendlyError(error));
      }
    } finally {
      pending.current=false;
      setChecking(false);
    }
  }

  const booking = reservationCheckout || (invoice?.source === "boothReservation" ? invoice : null);
  const expiresAt = reservationCheckout?.expiresAt ?? invoice?.expiresAt?.toMillis();
  const timedOrder = (reservationCheckout || invoice)?.status === "pending" && Number.isFinite(expiresAt);
  const timedBooking = timedOrder && !!booking;
  const now = useServerTimer(timedOrder);
  const remaining = timedOrder ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
  const stopped = config.festivalEnded || !config.paymentsEnabled ? "현재 결제가 중지되어 있습니다."
    : booking ? config.reservationsEnabled === false && "현재 온라인 예약 결제가 중지되어 있습니다."
    : invoice && config.onsitePaymentsEnabled === false && "현재 현장 결제가 중지되어 있습니다.";
  async function extendPayment() {
    if (!timedBooking || busy || expiresAt <= serverTime()) return;
    setBusy(true);
    setMsg("");
    try {
      const extend = httpsCallable(functions, "extendReservationPayment", { limitedUseAppCheckTokens:true });
      const {data} = await extend({id:booking.id, council:Boolean(reservationCheckout), expiresAt});
      if (reservationCheckout) setReservationCheckout(current => ({...current,expiresAt:data.expiresAt}));
      else setInvoice(current => ({...current,expiresAt:Timestamp.fromMillis(data.expiresAt)}));
      setMsg("결제 기한을 연장했습니다.");
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  async function read(q) {
    setScanning(false);
    setBusy(true);
    try {
      const order = await getDocFromServer(doc(db, "bank/checkout/orders", q.orderId));
      if (!order.exists()) throw Object.assign(new Error("존재하지 않는 주문 QR입니다."),{bsCode:"EVT-02"});
      const data = order.data();
      if (data.shopUid === q.shopId && data.status === "paid" && data.payerUid === profile.id) {
        setInvoice(null);
        setMsg("이미 결제가 완료된 주문입니다." + (data.reservationNo ? " 영수증 번호 " + data.reservationNo : ""));
        return;
      }
      if (data.shopUid !== q.shopId || data.status !== "pending")
        throw Object.assign(new Error("이미 사용되었거나 사용할 수 없는 주문 QR입니다."),{bsCode:"EVT-02"});
      await syncClock();
      if (data.expiresAt?.toMillis?.() <= serverTime())
        throw Object.assign(new Error("만료된 주문 QR입니다."),{bsCode:"EVT-01"});
      const freeBoothOrder = data.festivalBoothId && data.amount === 0;
      if ((!freeBoothOrder && data.amount < config.minPayment) || data.amount > config.maxPayment)
        throw new Error(`결제 가능 금액은 ${won(config.minPayment)}~${won(config.maxPayment)}입니다.`);
      setInvoice({ id: order.id, ...data });
      setMsg("");
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const orderId = params.get("orderId"), shopId = params.get("shopId");
    const checkoutId = params.get("checkout");
    if (params.has("externalCheckout")) {
      setMsg("운영이 종료된 외부 상점 결제 링크입니다.");
      return;
    }
    const hasQrOrder = Boolean(orderId || shopId);
    const requestedTargets = [hasQrOrder, Boolean(checkoutId)].filter(Boolean).length;
    if ((orderId && !shopId) || (!orderId && shopId) || requestedTargets > 1) {
      setMsg("결제 링크에는 하나의 결제 요청만 포함되어야 합니다. 링크를 다시 확인해 주세요.");
      return;
    }
    if (hasQrOrder) {
      void read({ orderId, shopId });
      return;
    }
    if (checkoutId) void checkCheckout();
  }, []);
  useEffect(()=>{
    if (!councilId) return;
    function resume() {
      if (!document.hidden && !busy) void checkCheckout();
    }
    function restored(event) { if (event.persisted) resume(); }
    window.addEventListener("online",resume);
    window.addEventListener("pageshow",restored);
    document.addEventListener("visibilitychange",resume);
    return ()=>{
      window.removeEventListener("online",resume);
      window.removeEventListener("pageshow",restored);
      document.removeEventListener("visibilitychange",resume);
    };
  },[councilId,busy]);
  async function pay(e) {
    e.preventDefault();
    const payable = reservationCheckout || invoice;
    let submitted=false;
    if (pending.current || checking || uncertain || payable?.status!=="pending") return;
    if (busy || !payable || stopped || (timedOrder && expiresAt <= serverTime())) return;
    // A recent credit may still be in transit. Both transactions check the live balance.
    setBusy(true);
    setMsg("");
    try {
      const target = 'bank/checkout/'+(reservationCheckout?'reservationCheckouts/':'orders/')+payable.id;
      setCode('');
      const grant=await authorize(method,target,payable.amount,code);
      submitted=true;
      trackPayment(profile.id,reservationCheckout?'council':'qr',payable.id);
      if (reservationCheckout) {
        try {
          const result = await httpsCallable(functions, "payReservationCheckout", { limitedUseAppCheckTokens: true })({ checkoutId: reservationCheckout.id, ...grant });
          trackPayment(profile.id,'council',payable.id,false);
          setReservationCheckout(current=>({...current,status:"paid"}));
          location.assign(result.data.returnUrl);
        } catch (error) {
          // Re-read only. A lost response must never start another charge.
          await checkCheckout(true,error);
          if(!paymentUnclear(error))trackPayment(profile.id,'council',payable.id,false);
          else window.dispatchEvent(new Event('festival-payment'));
          if (!["functions/unavailable","functions/deadline-exceeded","functions/internal","functions/aborted"].includes(error.code))
            setMsg(friendlyError(error));
        }
        return;
      }
      const charge = httpsCallable(functions, "processOrderPayment", {limitedUseAppCheckTokens:true, timeout:125000});
      const orderRef = doc(db, "bank/checkout/orders", invoice.id);
      const receiptNo = await settleQrOrder({
        charge: () => charge({orderId:invoice.id,...grant}),
        read: async () => {
          setMsg("결제 결과를 확인하고 있습니다.");
          return (await getDocFromServer(orderRef)).data();
        },
        payerUid:profile.id
      });
      trackPayment(profile.id,'qr',invoice.id,false);
      if (["boothReservation", "councilOnsite"].includes(invoice.source) || (invoice.festivalBoothId && invoice.amount === 0)) { location.assign(base + "reservations.html"); return; }
      if (invoice.amount > 0) void refreshBalance?.();
      setInvoice(null);
      setMsg("결제가 완료되었습니다." + (receiptNo ? " 영수증 번호 " + receiptNo : ""));
    } catch (e) {
      if(submitted){
        if(!reservationCheckout && !paymentUnclear(e))trackPayment(profile.id,'qr',payable.id,false);
        else window.dispatchEvent(new Event('festival-payment'));
      }
      setMsg(friendlyError(e,submitted && paymentUnclear(e)?"PAY-90":undefined));
    } finally {
      setBusy(false);
    }
  }
  if (councilId && (checking || uncertain || reservationCheckout?.status!=="pending" || remaining===0)) {
    const paid=reservationCheckout?.status==="paid";
    const refund=reservationCheckout?.refundStatus;
    const title=checking?"결제 결과를 확인하고 있습니다." : uncertain?"결제 결과 확인 필요" :
      refund==="awaiting_consent"?"상점의 환불 승인을 기다리고 있습니다." : refund==="declined"?"환불이 거절되었습니다." :
      refund==="approved"?"환불이 완료되었습니다." : refund==="processing"?"환불 처리 중입니다." :
      paid?"이미 결제가 완료된 주문입니다." : "결제 기한이 지났습니다.";
    return <section className="panel pay">
      <h2>학생회 먹거리 부스 결제</h2>
      <div className="invoice">
        <strong role="status">{title}</strong>
        {reservationCheckout?.reservationNo && <p>예약 번호 <strong>{reservationCheckout.reservationNo}</strong></p>}
        {uncertain && <p>연결이 복구되면 결제 결과를 다시 확인하세요. 새 주문을 만들지 마세요.</p>}
        {!checking && !uncertain && paid && <p>{reservationCheckout.menuName} · {won(reservationCheckout.amount)}</p>}
        {!checking && (uncertain || !paid || refund==="processing") &&
          <button type="button" onClick={()=>checkCheckout()}>결제 결과 다시 확인</button>}
        {!checking && !uncertain && !paid &&
          <button type="button" onClick={()=>location.assign(base+"reservation/")}>예약 화면으로</button>}
        <button type="button" className="secondary" onClick={()=>location.assign(base+"reservations.html")}>내 대기 현황</button>
        <button type="button" className="secondary" onClick={()=>location.assign(base+"history.html")}>거래 내역</button>
      </div>
      {uncertain && msg && <p className="notice">{msg}</p>}
    </section>;
  }
  return (
    <section className="panel pay">
      <h2>{reservationCheckout ? "학생회 먹거리 부스 결제" : booking ? "부스 예약 결제" : "QR 결제"}</h2>
      {reservationCheckout?.reservationNo && <p>예약 번호 <strong>{reservationCheckout.reservationNo}</strong></p>}
      {stopped ? (
        <div className="error">{stopped}</div>
      ) : (
        <>
          {scanning ? (
            <Scanner parse={text=>parseDonationQr(text) || parseOrderQr(text)}
              onRead={qr=>qr.token ? location.assign(donationUrl(qr.boothId,qr.token)) : read(qr)} onClose={() => setScanning(false)} />
          ) : !invoice && !reservationCheckout ? (
            <div className="scan-start">
              <Camera />
              <h3>부스의 결제 QR을 스캔하세요</h3>
              <p>카메라 사용 권한을 허용해야 합니다.</p>
              <button onClick={() => setScanning(true)}>
                <QrCode /> QR 스캔 시작
              </button>
            </div>
          ) : (
            <form onSubmit={pay} className="invoice">
              <div className="invoice-title">
                <span>결제 상점</span>
                <strong>{reservationCheckout ? "복성고 학생회 먹거리 부스" : invoice.shopName}</strong>
              </div>
              <div className="invoice-amount">
                <span>결제 금액</span>
                <strong>{won((reservationCheckout || invoice).amount)}</strong>
              </div>
              {invoice?.items && !reservationCheckout
                ? <ul>{invoice.items.map((item,index)=><li key={index}>{item.name} · {won(item.price)} × {item.quantity}개</li>)}</ul>
                : <p>{reservationCheckout ? `예약 메뉴: ${reservationCheckout.menuName}` : `상품: ${invoice.productName} ${invoice.quantity}개`}</p>}
              {timedOrder && <div className="invoice-title">
                <span>{booking ? '결제' : 'QR'} 남은 시간</span>
                <strong>{remaining ? `${Math.floor(remaining / 60)}분 ${String(remaining % 60).padStart(2, "0")}초 남음` : "만료됨"}</strong>
              </div>}
              <PaymentCode method={method} code={code} onCode={setCode} />
              {method==='passkey' && <p>결제 버튼을 누르면 기기에서 패스키를 확인합니다.</p>}
              {method==='passkey' && <PasskeyHelp busy={busy} failed={msg.includes('패스키')}
                order={reservationCheckout ? {checkout:reservationCheckout.id} : {orderId:invoice.id,shopId:invoice.shopUid}} />}
              <button disabled={busy || remaining === 0 || !['none','pin','passkey'].includes(method)}>
                {busy ? "결제 처리 중…" : invoice?.amount === 0 ? "0원 확인하고 접수" : `${won((reservationCheckout || invoice).amount)} 결제`}
              </button>
              {timedBooking && <button type="button" className="secondary" disabled={busy || remaining === 0} onClick={extendPayment}>결제 기한 1분 연장</button>}
              <button
                type="button"
                className="secondary"
                onClick={() => booking ? location.assign(`${base}index.html`) : setInvoice(null)}
              >
                {booking ? "홈으로" : "다시 스캔"}
              </button>
            </form>
          )}
        </>
      )}
      {msg && <p className="notice">{msg}</p>}
    </section>
  );
}

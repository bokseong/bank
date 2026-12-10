import { doc, getDocFromServer, Timestamp } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Camera, QrCode } from "lucide-react";
import { useEffect, useState } from "react";
import { base } from "../app/shared";
import { settleQrOrder } from "../qr";
import { Scanner } from "../components/Scanner";
import { friendlyError, won } from "../domain";
import { db, functions } from "../firebase";

export function Pay({ profile, config }) {
  const [invoice, setInvoice] = useState(null),
    [reservationCheckout, setReservationCheckout] = useState(null),
    [externalCheckout, setExternalCheckout] = useState(null),
    [scanning, setScanning] = useState(false),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState(""),
    [now, setNow] = useState(Date.now);
  const booking = reservationCheckout || (invoice?.source === "boothReservation" ? invoice : null);
  const expiresAt = reservationCheckout?.expiresAt ?? (booking ? invoice?.expiresAt?.toMillis() : null);
  const timedBooking = booking?.status === "pending" && Number.isFinite(expiresAt);
  const remaining = timedBooking ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
  useEffect(() => {
    if (!timedBooking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timedBooking, expiresAt]);

  async function extendPayment() {
    if (!timedBooking || busy || expiresAt <= Date.now()) return;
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
      if (!order.exists()) throw new Error("존재하지 않는 주문 QR입니다.");
      const data = order.data();
      if (data.shopUid === q.shopId && data.status === "paid" && data.payerUid === profile.id) {
        setInvoice(null);
        setMsg("이미 결제가 완료된 주문입니다.");
        return;
      }
      if (data.shopUid !== q.shopId || data.status !== "pending")
        throw new Error("이미 사용되었거나 사용할 수 없는 주문 QR입니다.");
      if (data.expiresAt?.toMillis?.() <= Date.now())
        throw new Error("만료된 주문 QR입니다.");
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
    const externalCheckoutId = params.get("externalCheckout");
    const hasQrOrder = Boolean(orderId || shopId);
    const requestedTargets = [hasQrOrder, Boolean(checkoutId), Boolean(externalCheckoutId)].filter(Boolean).length;
    if ((orderId && !shopId) || (!orderId && shopId) || requestedTargets > 1) {
      setMsg("결제 링크에는 하나의 결제 요청만 포함되어야 합니다. 링크를 다시 확인해 주세요.");
      return;
    }
    if (hasQrOrder) {
      void read({ orderId, shopId });
      return;
    }
    if (checkoutId) {
      setBusy(true);
      httpsCallable(functions, "getReservationCheckout")({ checkoutId })
        .then((result) => { setReservationCheckout(result.data.checkout); setMsg(""); })
        .catch((error) => setMsg(friendlyError(error)))
        .finally(() => setBusy(false));
      return;
    }
    if (externalCheckoutId) {
      setBusy(true);
      httpsCallable(functions, "getExternalCheckout")({ checkoutId: externalCheckoutId })
        .then((result) => { setExternalCheckout(result.data.checkout); setMsg(""); })
        .catch((error) => setMsg(friendlyError(error)))
        .finally(() => setBusy(false));
    }
  }, []);
  async function pay(e) {
    e.preventDefault();
    const payable = externalCheckout || reservationCheckout || invoice;
    if (busy || !payable || !config.paymentsEnabled || (timedBooking && expiresAt <= Date.now())) return;
    if (payable.amount > profile.balance) return setMsg("잔액이 부족합니다.");
    setBusy(true);
    setMsg("");
    try {
      if (reservationCheckout) {
        const result = await httpsCallable(functions, "payReservationCheckout", { limitedUseAppCheckTokens: true })({ checkoutId: reservationCheckout.id });
        location.assign(result.data.returnUrl);
        return;
      }
      if (externalCheckout) {
        const result = await httpsCallable(functions, "payExternalCheckout", { limitedUseAppCheckTokens: true })({ checkoutId: externalCheckout.id });
        location.assign(result.data.returnUrl);
        return;
      }
      const charge = httpsCallable(functions, "processOrderPayment", {limitedUseAppCheckTokens:true, timeout:125000});
      const orderRef = doc(db, "bank/checkout/orders", invoice.id);
      await settleQrOrder({
        charge: () => charge({orderId:invoice.id}),
        read: async () => {
          setMsg("결제 결과를 확인하고 있습니다.");
          return (await getDocFromServer(orderRef)).data();
        },
        payerUid:profile.id
      });
      if (["boothReservation", "councilOnsite"].includes(invoice.source) || (invoice.festivalBoothId && invoice.amount === 0)) { location.assign(base + "reservations.html"); return; }
      setInvoice(null);
      setMsg("결제가 완료되었습니다.");
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel pay">
      <h2>{externalCheckout ? "외부 사이트 결제" : reservationCheckout ? "학생회 부스 결제" : booking ? "부스 예약 결제" : "QR 결제"}</h2>
      {!config.paymentsEnabled ? (
        <div className="error">현재 결제가 중지되어 있습니다.</div>
      ) : (
        <>
          {scanning ? (
            <Scanner onRead={read} onClose={() => setScanning(false)} />
          ) : !invoice && !reservationCheckout && !externalCheckout ? (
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
                <strong>{externalCheckout ? externalCheckout.merchantName : reservationCheckout ? "복성고 학생회 부스" : invoice.shopName}</strong>
              </div>
              <div className="invoice-amount">
                <span>결제 금액</span>
                <strong>{won((externalCheckout || reservationCheckout || invoice).amount)}</strong>
              </div>
              {invoice?.items && !externalCheckout && !reservationCheckout
                ? <ul>{invoice.items.map((item,index)=><li key={index}>{item.name} · {won(item.price)} × {item.quantity}개</li>)}</ul>
                : <p>{externalCheckout ? `주문: ${externalCheckout.title}` : reservationCheckout ? `예약 메뉴: ${reservationCheckout.menuName}` : `상품: ${invoice.productName} ${invoice.quantity}개`}</p>}
              {timedBooking && <div className="invoice-title">
                <span>결제 기한</span>
                <strong>{remaining ? `${Math.floor(remaining / 60)}분 ${String(remaining % 60).padStart(2, "0")}초 남음` : "만료됨"}</strong>
              </div>}
              <button disabled={busy || remaining === 0}>
                {busy ? "결제 처리 중…" : invoice?.amount === 0 ? "0원 확인하고 접수" : `${won((externalCheckout || reservationCheckout || invoice).amount)} 결제`}
              </button>
              {timedBooking && <button type="button" className="secondary" disabled={busy || remaining === 0} onClick={extendPayment}>결제 기한 1분 연장</button>}
              <button
                type="button"
                className="secondary"
                onClick={() => externalCheckout || booking ? location.assign(`${base}index.html`) : setInvoice(null)}
              >
                {externalCheckout || booking ? "은행 홈으로" : "다시 스캔"}
              </button>
            </form>
          )}
        </>
      )}
      {msg && <p className="notice">{msg}</p>}
    </section>
  );
}

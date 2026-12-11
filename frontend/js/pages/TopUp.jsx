import { Timestamp, collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useState } from "react";
import { AUTO_TOPUP_PACKAGES } from "../app/shared";
import { friendlyError, won } from "../domain";
import { db, functions } from "../firebase";

export function AutoTopUp({ profile, config }) {
  const [cart, setCart] = useState(() => Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0]))), [order, setOrder] = useState(null), [queue, setQueue] = useState(null), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false), [now, setNow] = useState(Date.now());
  const enabled = config.autoTopupEnabled === true && config.topupEnabled !== false;
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (!profile?.id) return undefined;
    return onSnapshot(query(collection(db, "bank/topup/topUpOrders"), where("uid", "==", profile.id), orderBy("createdAt", "desc"), limit(1)), (snap) => {
      const latest = snap.docs[0];
      if (latest) setOrder({ id: latest.id, ...latest.data() });
    }, () => setMsg("최근 충전 요청을 불러올 수 없습니다."));
  }, [profile?.id]);
  async function copy(value, label) {
    try { await navigator.clipboard.writeText(String(value)); setMsg(`${label}을(를) 복사했습니다.`); }
    catch { setMsg("복사하지 못했습니다. 길게 눌러 직접 복사해 주세요."); }
  }
  async function createOrder(e) {
    e.preventDefault();
    const requestedPoints = AUTO_TOPUP_PACKAGES.reduce((sum, amount) => sum + amount * Number(cart[amount] || 0), 0);
    if (!requestedPoints || requestedPoints > 20000) return setMsg("상품권 구매 금액은 한 번에 1,000원 이상, 20,000원 이하로 선택해 주세요.");
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "createTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ packageQuantities: cart });
      if (result.data?.queued) {
        setQueue({ id: result.data.queueId, sequence: result.data.sequence, position: 1 });
        setCart(Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0])));
        setMsg("현재 같은 충전 금액 신청자가 많습니다. 대기열에 등록했으며, 고유 금액이 생기면 선착순으로 자동 배정합니다.");
        return;
      }
      setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
      setCart(Object.fromEntries(AUTO_TOPUP_PACKAGES.map((amount) => [amount, 0])));
      setMsg("고유 입금 금액을 발급했습니다. 안내 금액 그대로 송금해 주세요.");
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function claimQueue() {
    if (!queue?.id || busy) return;
    try {
      const result = await httpsCallable(functions, "claimQueuedTopUpOrderV2", { limitedUseAppCheckTokens: true })({ queueId: queue.id });
      if (result.data?.queued) {
        setQueue((current) => current ? { ...current, position: result.data.position || current.position } : current);
        return;
      }
      if (result.data?.orderId && result.data?.expiresAt) {
        setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
        setQueue(null);
        setMsg("대기열 순서가 되어 고유 입금 금액을 배정했습니다. 안내 금액 그대로 송금해 주세요.");
      }
    } catch (error) { setMsg(friendlyError(error)); }
  }
  useEffect(() => {
    if (!queue?.id) return undefined;
    void claimQueue();
    const timer = window.setInterval(() => void claimQueue(), 15000);
    return () => window.clearInterval(timer);
  }, [queue?.id]);
  const requestedPoints = Number(order?.requestedPoints || 0);
  const transferAmount = Number(order?.transferAmount || 0);
  async function extendOrder() {
    if (!order || busy) return;
    setBusy(true);
    try {
      const extend = httpsCallable(functions, "extendTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const {data} = await extend({orderId:order.id});
      setOrder(current => current?.id === order.id ? {...current, expiresAt:Timestamp.fromMillis(data.expiresAt), extensionCount:1} : current);
      setMsg("입금 기한을 1분 연장했습니다.");
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  const expired = order?.expiresAt?.toMillis?.() && order.expiresAt.toMillis() < now;
  return <>
    <section className="panel auto-topup">
      <h2>상품권 구매·자동 충전</h2>
      <p><b>{profile.name}</b> 본인 계정에만 충전됩니다. 시스템이 발급한 <b>정확한 입금 금액</b>을 학생회 계좌로 송금하면, 운영 기기의 은행 입금 알림과 자동으로 대조해 선택한 포인트를 지급합니다.</p>
      {!enabled && <p className="error">충전 기능이 아직 준비되지 않았습니다. 운영 기기 연결 상태를 관리자에게 확인해 주세요.</p>}
      <form onSubmit={createOrder}>
        <fieldset className="topup-package-grid" disabled={!enabled || busy}>
          <legend>구매할 상품권 <small>합계 {won(AUTO_TOPUP_PACKAGES.reduce((sum, amount) => sum + amount * Number(cart[amount] || 0), 0))} / 최대 20,000원</small></legend>
          {AUTO_TOPUP_PACKAGES.map((packageAmount) => <label key={packageAmount}>{won(packageAmount)}<input aria-label={`${won(packageAmount)} 수량`} inputMode="numeric" value={cart[packageAmount] || ""} onChange={(e) => setCart({ ...cart, [packageAmount]: Math.min(20, Number(e.target.value.replace(/\D/g, "") || 0)) })} placeholder="0" /></label>)}
        </fieldset>
        <button disabled={!enabled || busy}>{busy ? "고유 금액을 발급하는 중…" : "입금 금액 발급"}</button>
      </form>
      <p className="hint">결제 금액은 상품권 금액보다 몇십 원 적게 안내됩니다. 입금하신 분을 확인하기 위한 것이니, 안내된 금액을 그대로 이체해 주세요.</p>
      <p className="hint">결제 후 포인트가 들어오지 않거나, 현금으로 포인트를 충전하고 싶으시면 기부 부스로 문의해 주세요.</p>
    </section>
    {queue && <section className="panel topup-order"><h2>고유 금액 배정 대기</h2><p>사용자가 많으니 잠시 기다려 주세요.</p><p><b>대기 순번: {queue.position || 1}번</b> · 고유 금액이 생기면 최대 15초 안에 선착순으로 배정합니다.</p><button type="button" className="secondary" onClick={claimQueue}>지금 다시 확인</button></section>}
    {order && <section className="panel topup-order">
      <h2>{order.status === "paid" ? "충전 완료" : (expired || order.status === "expired") ? "처리됨 · 기한 만료 (미지급)" : "송금 안내"}</h2>
      {order.status === "paid" ? <p className="success">{requestedPoints.toLocaleString("ko-KR")}P가 자동 충전되었습니다. 지갑 잔액과 거래 내역에서 확인해 주세요.</p> : (expired || order.status === "expired") ? <p>입금 확인 전에는 포인트가 지급되지 않습니다. 기한 안에 입금했다면 운영 본부에 확인을 요청하세요.</p> : <>
        <div className="topup-amount"><span>반드시 송금할 고유 금액</span><strong>{won(transferAmount)}</strong><small>충전 포인트: {requestedPoints.toLocaleString("ko-KR")}P · 적용 혜택: {won(Number(order.subsidyAmount || 0))}</small></div>
        <dl className="topup-details">
          <div><dt>받는 계좌</dt><dd>{order.bankAccountLabel || config.bankAccountLabel}</dd></div>
          <div><dt>계좌번호</dt><dd>{order.bankAccountNumber || config.bankAccountNumber || "관리자 설정 필요"}</dd></div>
          <div><dt>고유 차감액</dt><dd>{won(Number(order.subsidyAmount || 0))}</dd></div>
          <div><dt>입금 기한</dt><dd>{order.expiresAt?.toDate?.().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) || "설정 확인 중"}까지</dd></div>
        </dl>
        <div className="topup-actions">{!order.extensionCount && <button type="button" disabled={busy} onClick={extendOrder}>1분 연장</button>}<button type="button" className="secondary" onClick={() => copy(transferAmount, "입금 금액")}>금액 복사</button><button type="button" className="secondary" onClick={() => copy(order.bankAccountNumber || config.bankAccountNumber, "계좌번호")}>계좌번호 복사</button></div>
        <p className="hint">어느 은행 앱에서든 평소처럼 송금하면 됩니다. 화면에 표시된 고유 금액을 위 기한 안에 송금해야 하며, 만료·불일치 건은 기부 부스에 문의해 주세요.</p>
      </>}
    </section>}
    <section className="panel"><h2>정산 안내</h2><p>포인트로 바꾼 돈은 다시 현금으로 돌려드리지 않습니다. 축제가 끝나면 각 부스가 받은 포인트만큼 부스에 돈을 나눠 드리고, 쓰지 않고 남은 금액은 기부할 예정입니다.</p>
<p>결제를 취소하거나 환불받고 싶으면 거래 내역에서 요청해 주세요. 상대방이 동의하면 바로 처리되고, 환불은 포인트로 돌아옵니다.</p></section>
    {msg && <p className="notice">{msg}</p>}
  </>;
}

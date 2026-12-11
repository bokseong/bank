import { Timestamp, collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useState } from "react";
import { TOPUP_MAX, TOPUP_QUICK_ADDS, TOPUP_STEP, topUpPackages } from "../app/topup";
import { friendlyError, won } from "../domain";
import { db, functions } from "../firebase";

export function AutoTopUp({ profile, config }) {
  const [amount, setAmount] = useState(0), [order, setOrder] = useState(null), [queue, setQueue] = useState(null), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false), [now, setNow] = useState(Date.now());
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
    if (!amount || amount > TOPUP_MAX) return setMsg("충전 금액은 1,000원부터 20,000원까지 고를 수 있어요.");
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "createTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ packageQuantities: topUpPackages(amount) });
      if (result.data?.queued) {
        setQueue({ id: result.data.queueId, sequence: result.data.sequence, position: 1 });
        setAmount(0);
        setMsg("현재 같은 충전 금액 신청자가 많습니다. 대기열에 등록했으며, 고유 금액이 생기면 선착순으로 자동 배정합니다.");
        return;
      }
      setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
      setAmount(0);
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
  const changeAmount = (next) => setAmount(Math.max(0, Math.min(TOPUP_MAX, next)));
  const step = order && order.status === "pending" && !expired ? 3 : queue ? 2 : 1;
  return <>
    <section className="panel auto-topup">
      <ol className="topup-steps" aria-label="충전 순서">
        {["금액 고르기", "입금 금액 받기", "송금"].map((label, index) => <li key={label} className={index + 1 === step ? "on" : undefined} aria-current={index + 1 === step ? "step" : undefined}>{index + 1} {label}</li>)}
      </ol>
      {!enabled && <p className="error">충전 기능이 아직 준비되지 않았습니다. 운영 기기 연결 상태를 관리자에게 확인해 주세요.</p>}
      <form onSubmit={createOrder}>
        <div className="topup-picker" role="group" aria-labelledby="topup-amount-title">
          <h2 id="topup-amount-title">충전할 금액</h2>
          <div className="topup-stepper">
            <button type="button" className="plain topup-step-down" aria-label="1,000원 빼기" disabled={!enabled || busy || amount <= 0} onClick={() => changeAmount(amount - TOPUP_STEP)}>−</button>
            <output aria-live="polite">{won(amount)}</output>
            <button type="button" className="topup-step-up" aria-label="1,000원 더하기" disabled={!enabled || busy || amount >= TOPUP_MAX} onClick={() => changeAmount(amount + TOPUP_STEP)}>+</button>
          </div>
          <div className="topup-quick">
            {TOPUP_QUICK_ADDS.map((add) => <button key={add} type="button" className="plain" disabled={!enabled || busy || amount + add > TOPUP_MAX} onClick={() => changeAmount(amount + add)}>+{add.toLocaleString("ko-KR")}</button>)}
            <button type="button" className="plain" disabled={!enabled || busy || amount >= TOPUP_MAX} onClick={() => changeAmount(TOPUP_MAX)}>최대</button>
          </div>
          <p className="topup-limits"><span>1,000원 단위</span><span>최대 20,000원</span></p>
        </div>
        <button className="topup-submit" disabled={!enabled || busy || !amount}>{busy ? "입금 금액을 받는 중…" : "입금 금액 받기"}</button>
      </form>
      <p className="hint">포인트가 들어오지 않으면 기부 부스로 문의해 주세요.</p>
      <details className="topup-more">
        <summary>환불·정산 안내</summary>
        <p>충전한 포인트는 현금으로 돌려드리지 않아요. 남은 금액은 축제 후 기부돼요.</p>
        <p>결제 취소·환불은 거래 내역에서 요청해 주세요.</p>
      </details>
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
        <p className="hint">누가 보냈는지 확인하려고 충전 금액보다 몇십 원 적게 안내돼요. 이 금액 그대로, 기한 안에 보내 주세요.</p>
      </>}
    </section>}
    {msg && <p className="notice">{msg}</p>}
  </>;
}

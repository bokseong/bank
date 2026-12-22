import "../../css/topup.css";
import { useActionProgress } from "../app/useActionProgress";
import { withProgress } from "../../public/action-progress.js";
import { useServerTimer } from "../app/serverTime";
import { Timestamp, collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useRef, useState } from "react";
import { TOPUP_MAX, TOPUP_QUICK_ADDS, TOPUP_STEP, topUpPackages, topUpQueueView } from "../app/topup";
import { friendlyError, won } from "../domain";
import { functions } from "../firebase";
import { db } from "../firestoreClient";

export function AutoTopUp({ profile, config, refreshBalance }) {
  const [amount, setAmount] = useState(0), [followId, setFollowId] = useState(null), [order, setOrder] = useState(null), [queue, setQueue] = useState(null), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const checking = useRef(false);
  useActionProgress(busy, "충전 요청을 처리하고 있어요");
  const [claiming,setClaiming]=useState(false);
  const enabled = !config.festivalEnded && !config.collectorPaused && config.newTopupsEnabled !== false && config.systemOpen !== false && config.autoTopupEnabled === true && config.topupEnabled !== false;
  const topupMax = Math.max(0, Math.floor(Math.min(TOPUP_MAX, Number(config.maxTopupAmount) || TOPUP_MAX) / TOPUP_STEP) * TOPUP_STEP);
  const deadline=order?.expiresAt?.toMillis?.();
  const now=useServerTimer(!!queue || order?.status==="pending" || restoring);
  const autoClaim=useRef(false);
  const syncedOrder = useRef(null);
  useEffect(() => {
    if (order?.status !== "paid" || !order.id || order.id !== followId || syncedOrder.current === order.id) return;
    syncedOrder.current = order.id;
    if (!order.transactionId || order.transactionId !== profile.lastTransactionId) void refreshBalance?.();
  }, [order, followId, profile.lastTransactionId, refreshBalance]);
  const offerSeconds=queue?.offerUntil ? Math.max(0,Math.min(30,Math.ceil((queue.offerUntil-now)/1000))) : null;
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
  async function createOrder(e, test = false) {
    e.preventDefault();
    if (!test && (!amount || amount > topupMax)) return setMsg(`충전 금액은 1,000원부터 ${topupMax.toLocaleString("ko-KR")}원까지 고를 수 있어요.`);
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "createTopUpOrderV2", { limitedUseAppCheckTokens: true });
      let result;
      try {
        result = await call(test ? { test: true } : { packageQuantities: topUpPackages(amount) });
      } catch (error) {
        const uncertain=['functions/aborted','functions/deadline-exceeded','functions/unavailable','functions/internal'];
        if (!uncertain.includes(error.code)) throw error;
        const resume=httpsCallable(functions,'claimQueuedTopUpOrderV2',{limitedUseAppCheckTokens:true});
        for (const delay of [500,1500,3000]) {
          await new Promise(resolve=>setTimeout(resolve,delay));
          let data;
          try { ({data}=await resume({resume:true,accept:false})); }
          catch (lookupError) {
            if (uncertain.includes(lookupError.code)) continue;
            throw lookupError;
          }
          if (data.queued || data.orderId) {
            applyClaim(data);
            setAmount(0);
            setMsg('기존 충전 신청을 확인했습니다. 중복 신청하지 마세요.');
            return;
          }
        }
        setMsg('충전 신청 결과를 확인하지 못했습니다. 입금하지 말고 잠시 후 이 페이지를 다시 열어 주세요.');
        return;
      }
      if (result.data?.queued) {
        autoClaim.current=!document.hidden;
        setQueue(topUpQueueView(result.data));
        setAmount(0);
        return;
      }
      setOrder({ id: result.data.orderId, ...result.data, status: "pending", expiresAt: Timestamp.fromMillis(result.data.expiresAt) });
      setAmount(0);
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  function applyClaim(data) {
    if (data.queued) {
      setQueue(topUpQueueView(data));
      if(!data.offerUntil && !document.hidden) autoClaim.current=true;
      return;
    }
    setQueue(null);
    if (data.closed) setMsg("대기 신청이 종료되었습니다. 다시 신청해 주세요.");
    if (data.orderId && data.expiresAt) {
      setOrder({id:data.orderId,...data,status:data.status || "pending",expiresAt:Timestamp.fromMillis(data.expiresAt)});
    }
  }
  // Recover by authenticated UID, even if the original queue response never reached this browser.
  useEffect(() => {
    let active = true;
    setQueue(null);
    setRestoring(true);
    const resume = httpsCallable(functions, "claimQueuedTopUpOrderV2", { limitedUseAppCheckTokens: true });
    resume({resume:true,accept:false}).then(({data}) => { if (active) applyClaim(data); })
      .catch(error => { if (active) setMsg(friendlyError(error)); })
      .finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, [profile.id]);
  async function claimQueue(confirm=false) {
    if (document.hidden) { autoClaim.current=false; return; }
    if (!queue?.id || busy || checking.current) return;
    checking.current = true;
    setClaiming(true);
    try {
      const {data} = await httpsCallable(functions, "claimQueuedTopUpOrderV2", { limitedUseAppCheckTokens: true })({queueId:queue.id,accept:confirm===true || autoClaim.current});
      applyClaim(data);
    } catch (error) { setMsg(friendlyError(error)); }
    finally { checking.current = false; setClaiming(false); }
  }
  useEffect(() => {
    if (!queue?.id || busy || config.festivalEnded) return;
    let timer,live=true;
    async function poll(){
      if(!live || document.hidden || navigator.onLine===false)return;
      await claimQueue();
      if(live) schedule(false);
    }
    function schedule(resume=true){
      clearTimeout(timer);
      if(!document.hidden && navigator.onLine!==false)
        timer=setTimeout(poll,resume?300+Math.random()*1500:(queue.offerUntil?2000:8000)*(0.9+Math.random()*0.2));
    }
    schedule(false);
    document.addEventListener("visibilitychange",schedule);
    window.addEventListener("online",schedule);
    window.addEventListener("focus",schedule);
    return () => {
      live=false;window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",schedule);
      window.removeEventListener("online",schedule);
      window.removeEventListener("focus",schedule);
    };
  }, [queue?.id,queue?.offerUntil,busy,config.festivalEnded]);
  const requestedPoints = Number(order?.requestedPoints || 0);
  const transferAmount = Number(order?.transferAmount || 0);
  async function extendOrder() {
    if (!order || busy) return;
    setBusy(true);
    try {
      const extend = httpsCallable(functions, "extendTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const {data} = await extend({orderId:order.id});
      setOrder(current => current?.id === order.id ? {...current, expiresAt:Timestamp.fromMillis(data.expiresAt), extensionCount:1} : current);
      setMsg("입금 기한을 2분 연장했습니다.");
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  async function cancelRequest() {
    if (busy || !(queue?.id || order?.id)) return;
    if (!window.confirm(queue && !pendingOrder ? "충전 신청을 취소할까요?" : "이미 송금했다면 취소하지 마세요. 충전 신청을 취소할까요?")) return;
    setBusy(true); setMsg("");
    try {
      await httpsCallable(functions, "cancelTopUpRequestV2", { limitedUseAppCheckTokens: true })(queue && !pendingOrder ? { queueId: queue.id } : { orderId: order.id });
      if (queue && !pendingOrder) setQueue(null); else setOrder((current) => current ? { ...current, status: "cancelled" } : current);
      setFollowId(null);
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  const expired = order?.status === "expired" || (deadline && deadline <= now);
  const left = Math.max(0, Math.min(order?.extensionCount ? 300 : 180, Math.ceil((deadline-now)/1000)));
  const changeAmount = (next) => setAmount(Math.max(0, Math.min(topupMax, next)));
  const pendingOrder = Boolean(order && order.status === "pending" && !expired);
  // 입금 금액을 받으면 금액 고르기 대신 송금 안내 화면으로 넘어간다. 송금이 끝나거나 기한이 지나면
  // 이번에 따라가던 신청의 결과 화면을 보여 주고, '다시 충전하기'로 처음 화면에 돌아간다.
  useEffect(() => { if (pendingOrder) { setFollowId(order.id); setQueue(null); } }, [pendingOrder, order?.id]);
  const view = pendingOrder ? "transfer" : queue ? "queue" : order && order.id === followId ? "done" : "pick";
  const step = { pick: 1, queue: 2, transfer: 3, done: 3 }[view];
  function restart() { setFollowId(null); setMsg(""); }
  if (restoring) return <section className="panel auto-topup" role="status">충전 신청을 확인하고 있어요.</section>;
  return <>
    <section className="panel auto-topup">
      <ol className="topup-steps" aria-label="충전 순서">
        {["금액 고르기", "입금 금액 받기", "송금"].map((label, index) => <li key={label} className={index + 1 === step ? "on" : undefined} aria-current={index + 1 === step ? "step" : undefined}>{index + 1} {label}</li>)}
      </ol>
      {!enabled && view === "pick" && <p className="error">{config.festivalEnded ? "축제 종료로 신규 충전 신청이 중지됐습니다." : config.collectorPaused ? (config.collectorRecovered
        ? "입금 확인기가 다시 연결됐어요. 관리자가 접수를 재개하면 새로 신청할 수 있어요. 이미 송금했다면 다시 보내지 마세요."
        : "입금 확인기 연결을 점검하고 있어요. 새 신청은 잠시 기다려 주세요. 이미 송금했다면 다시 보내지 마세요.") : config.newTopupsEnabled === false ? "신규 자동 충전 접수가 일시 중지되었습니다. 기존 신청은 계속 처리됩니다." : "충전 기능이 아직 준비되지 않았습니다. 운영 기기 연결 상태를 관리자에게 확인해 주세요."}</p>}
      {view === "pick" && <>
        <form onSubmit={createOrder}>
          <div className="topup-picker" role="group" aria-labelledby="topup-amount-title">
            <h2 id="topup-amount-title">충전할 금액</h2>
            <div className="topup-stepper">
              <button type="button" className="plain topup-step-down" aria-label="1,000원 빼기" disabled={!enabled || busy || amount <= 0} onClick={() => changeAmount(amount - TOPUP_STEP)}>−</button>
              <output aria-live="polite">{won(amount)}</output>
              <button type="button" className="topup-step-up" aria-label="1,000원 더하기" disabled={!enabled || busy || amount >= topupMax} onClick={() => changeAmount(amount + TOPUP_STEP)}>+</button>
            </div>
            <div className="topup-quick">
              {TOPUP_QUICK_ADDS.map((add) => <button key={add} type="button" className="plain" disabled={!enabled || busy || amount + add > topupMax} onClick={() => changeAmount(amount + add)}>+{add.toLocaleString("ko-KR")}</button>)}
              <button type="button" className="plain" disabled={!enabled || busy || amount >= topupMax} onClick={() => changeAmount(topupMax)}>최대</button>
            </div>
            <p className="topup-limits"><span>1,000원 단위</span><span>최대 {topupMax.toLocaleString("ko-KR")}원</span></p>
          </div>
          <button className="topup-submit" disabled={!enabled || busy || !amount}>{busy ? "입금 금액을 받는 중…" : "입금 금액 받기"}</button>
        </form>
        {config.topupTestEnabled === true && <button type="button" className="plain topup-test" disabled={!enabled || busy} onClick={(e) => createOrder(e, true)}>1원 테스트 충전</button>}
        <p className="hint">입금 기한은 3분이고, 만료 전에 한 번만 2분 연장할 수 있어요. 기한이 지나면 금액을 잠그고 관리자 확인 후 다시 배정해요.</p>
      </>}
      {view === "queue" && <div className="topup-order">
        {config.festivalEnded ? <p>축제가 종료되어 새 입금 금액을 발급하지 않습니다. 송금하지 마세요.</p> : <>
        <h2>입금 금액을 준비하고 있어요</h2>
        <p>지금 충전하는 사람이 많아요. 순서가 되면 이 화면이 송금 안내로 바뀌어요.</p>
        <p role="status" aria-live="polite"><b>{offerSeconds === 0 ? "대기 상태를 다시 확인하고 있어요" :
          offerSeconds != null ? "지금 입금 금액을 받을 수 있어요" :
          queue.ahead == null ? "대기 인원을 확인하고 있어요" :
          queue.ahead === 0 ? "내 앞에 0명 · 다음 차례예요" : `내 앞에 ${queue.ahead}명 · 대기 ${queue.position}번`}</b></p>
        <p className="hint">{queue.requestedPoints ? queue.requestedPoints.toLocaleString("ko-KR")+"P" : "같은 금액"} 충전 대기자 기준이에요.</p>
        {offerSeconds != null ? <p role="timer">확인까지 {offerSeconds}초 남았어요. 시간이 지나면 다음 사람에게 차례가 넘어갑니다.</p> :
          <p className="hint">화면을 떠나면 차례가 왔을 때 30초 안에 확인해 주세요.</p>}
        <button type="button" className="secondary" disabled={busy || claiming || offerSeconds===0} onClick={()=>withProgress("입금 금액을 확인하고 있어요", () => claimQueue(true))}>{offerSeconds != null ? "입금 금액 받기" : "지금 다시 확인"}</button></>}
        <button type="button" className="plain topup-cancel" disabled={busy || claiming} onClick={cancelRequest}>신청 취소</button>
      </div>}
      {view === "transfer" && <div className="topup-order">
        <h2>이 금액을 보내 주세요</h2>
        <div className="topup-amount"><span>송금할 금액</span><strong>{won(transferAmount)}</strong><small>충전 포인트 {requestedPoints.toLocaleString("ko-KR")}P</small></div>
        <dl className="topup-details">
          <div><dt>받는 계좌</dt><dd>{order.bankAccountLabel || config.bankAccountLabel}</dd></div>
          <div><dt>계좌번호</dt><dd>{order.bankAccountNumber || config.bankAccountNumber || "관리자 설정 필요"}</dd></div>
          <div><dt>남은 시간</dt><dd role="timer">{Math.floor(left/60)}분 {String(left%60).padStart(2,"0")}초</dd></div>
        </dl>
        <div className="topup-actions">{!config.festivalEnded && !order.extensionCount && <button type="button" disabled={busy} onClick={extendOrder}>2분 연장</button>}<button type="button" className="secondary" onClick={() => copy(transferAmount, "입금 금액")}>금액 복사</button><button type="button" className="secondary" onClick={() => copy(order.bankAccountNumber || config.bankAccountNumber, "계좌번호")}>계좌번호 복사</button></div>
        <p className="hint">{order.test ? "테스트 충전이에요. 이 금액을 보내면 보낸 만큼 포인트로 충전돼요." : "입금 확인을 위해 신청 금액과 같거나 최대 30원 적은 금액이 배정돼요. 이 금액 그대로, 기한 안에 보내 주세요. 다시 배정된 금액 등 확인이 어려운 입금은 담당자가 대조해요."}</p>
        <p className="hint">기기 알림을 켜면 입금 마감 30초 전과 만료 시점에 알려 드려요. 알림이 늦어질 수 있으니 남은 시간을 확인하세요.</p>
        <button type="button" className="plain topup-cancel" disabled={busy || claiming} onClick={cancelRequest}>신청 취소</button>
      </div>}
      {view === "done" && <div className="topup-order">
        <h2>{order.status === "paid" ? "충전 완료" : "입금 기한이 지났어요"}</h2>
        {order.status === "paid" ? <p className="success">{requestedPoints.toLocaleString("ko-KR")}P가 충전됐어요. 지갑 잔액과 거래 내역에서 확인할 수 있어요.</p> : <div role="alert"><p className="error">기한이 지났어요. 이전 금액은 관리자 확인 후 다시 배정되니 송금하지 마세요.</p><p>이미 송금했다면 다시 보내지 말고 기부 부스에 입금 확인을 요청하세요.</p></div>}
        <button type="button" className="topup-submit" onClick={restart}>다시 충전하기</button>
      </div>}
    </section>
    {msg && view !== "done" && <p className="notice">{msg}</p>}
    <section className="panel topup-policy" aria-labelledby="topup-policy-title">
      <h2 id="topup-policy-title">환불·정산 안내</h2>
      <p><strong>행사 종료 후 개인별 미사용 포인트, 학생회 부스 수입과 기부 부스에 모인 포인트는 전액 기부할 예정입니다.</strong> 사이트에서 현금으로 출금할 수 없으니 필요한 만큼만 충전하세요. 정산·환급 관련 문의는 학생회 기부 부스에서 받습니다.</p>
      <p>결제를 취소하거나 환불받고 싶으면 거래 내역에서 요청해 주세요. 상대방이 동의하면 바로 처리되고, 환불은 포인트로 돌아옵니다.</p>
    </section>
  </>;
}

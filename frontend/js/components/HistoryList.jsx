import { withProgress } from "../../public/action-progress.js";
import { collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import {httpsCallable} from '../app/deviceCall';
import { Banknote, QrCode } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { base, types } from "../app/shared";
import { friendlyError, won } from "../domain";
import { functions } from "../firebase";
import { db } from "../firestoreClient";
import {useServerTimer} from "../app/serverTime";
import {refundDeadline,refundWindow} from "../app/refund-window";

export function PaymentAuditList() {
  const [rows, setRows] = useState([]), [more, setMore] = useState(true), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    setBusy(true);
    try {
      const call = httpsCallable(functions, "listPaymentAudit");
      const { data } = await call({ before: rows.at(-1)?.transactionId ?? null });
      setRows([...rows, ...data.rows]);
      setMore(data.more);
      setMessage(data.rows.length || rows.length ? "" : "기록된 결제가 없습니다.");
    } catch (e) { setMessage(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h2>전체 결제·환불 로그</h2>
    {rows.map(row => <div key={row.transactionId}>
      <strong>{types[row.event] || row.event} · {won(row.amount)}</strong>
      <p>{new Date(row.atKst || row.at).toLocaleString("ko-KR", {timeZone:"Asia/Seoul"})} KST · {row.boothName}</p>
      {row.payerUid && <p>결제자 · {row.payerName || "이름 미확인"} · UID {row.payerUid}</p>}
      <p>출발 {row.fromUid} → 도착 {row.toUid}</p><p>결제 코드 {row.paymentCode}</p>
    </div>)}
    {more && <button disabled={busy} onClick={load}>{rows.length ? "더 보기" : "전체 로그 조회"}</button>}
    <p role="status">{message}</p>
  </section>;
}

export function HistoryList({ uid, admin = false, canPay = false, canCancel = false }) {
  const [items, setItems] = useState([]);
  const [latestRequest, setLatestRequest] = useState(() => new Map());
  const [historyError, setHistoryError] = useState("");
  function receiveRequests(snapshot) {
    // Firestore returns newest first. Keep the first request for each transaction.
    const byTransaction=new Map();
    for (const doc of snapshot.docs) {
      const request=doc.data();
      if (!byTransaction.has(request.transactionId)) byTransaction.set(request.transactionId,request);
    }
    setLatestRequest(byTransaction);
  }
  const until=useMemo(()=>items.reduce((last,item)=>
    item.payerUid===uid ? Math.max(last,refundDeadline(item)) : last,0),[items,uid]);
  const now=useServerTimer(until>0,until);
  useEffect(() => {
    const q = admin
      ? query(
          collection(db, "bank/ledger/transactions"),
          orderBy("createdAt", "desc"),
          limit(100),
        )
      : query(
          collection(db, "bank/ledger/transactions"),
          where("participantUids", "array-contains", uid),
          orderBy("createdAt", "desc"),
          limit(30),
        );
    return onSnapshot(
      q,
      (s) => setItems(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => setHistoryError("결제 내역을 불러오지 못했습니다."),
    );
  }, [uid, admin]);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      query(collection(db, "bank/ledger/cancellationRequests"), where("participantUids", "array-contains", uid), orderBy("createdAt","desc"), limit(100)),
      receiveRequests,
      () => setHistoryError("환불 및 결제 취소 상태를 불러오지 못했습니다."),
    );
  }, [uid, admin]);
  async function requestCancellation(transactionId, kind) {
    const label = kind === "refund" ? "환불" : "결제 취소";
    if (!window.confirm(`${label}를 요청합니까? 결제 상대방이 동의하면 포인트가 즉시 되돌아갑니다.`)) return;
    try {
      const call = httpsCallable(functions, "createPaymentReversalRequest", { limitedUseAppCheckTokens: true });
      await withProgress(`${label} 요청을 보내고 있어요`, () => call({ transactionId, kind }));
      window.alert(`${label} 요청이 접수되었습니다. 상대방의 동의가 필요합니다.`);
    } catch (e) { window.alert(friendlyError(e)); }
  }
  async function refundReservation(transactionId) {
    if (!window.confirm("학생회 먹거리 부스에 환불을 요청할까요? 승인하면 수령 전 예약이 취소됩니다.")) return;
    try {
      const call = httpsCallable(functions, "requestReservationRefund", { limitedUseAppCheckTokens: true });
      const { data } = await withProgress("예약 환불을 처리하고 있어요", () => call({ transactionId }));
      window.alert(({ awaiting_consent:"학생회 먹거리 부스의 승인을 기다리고 있습니다.", processing: "환불을 접수했습니다. 결제 내역에서 처리 결과를 확인하세요.", approved: "환불이 완료되었습니다.", declined: "기한이 지났거나 환불할 수 없는 예약입니다." })[data.status]);
    } catch (e) { window.alert(friendlyError(e)); }
  }
  async function respondToCancellation(request, approved) {
    const label = request.kind === "refund" ? "환불" : "결제 취소";
    if (!window.confirm(approved ? `${label} 요청에 동의합니까? 동의하면 포인트가 즉시 되돌아갑니다.` : `${label} 요청을 거절합니까?`)) return;
    try {
      const call = httpsCallable(functions, "respondPaymentReversal", { limitedUseAppCheckTokens: true });
      await withProgress("요청을 처리하고 있어요", () => call({ transactionId: request.transactionId, approve: approved }));
      window.alert(approved ? "동의가 완료되어 포인트를 되돌렸습니다." : "요청을 거절했습니다.");
    } catch (e) { window.alert(friendlyError(e)); }
  }
  return (
    <section className="panel">
      <h2>결제 내역</h2>
      {canPay && <a className="pay-now" href={`${base}payment.html`}><QrCode /> 결제하기</a>}
      <div className="list">
        {historyError && <div role="alert">{historyError} <button onClick={() => location.reload()}>다시 불러오기</button></div>}
        {!historyError && !items.length && (
          <div className="empty">아직 결제 내역이 없습니다.</div>
        )}
        {items.map((x) => {
          const reversal = latestRequest.get(x.id);
          const label = reversal?.kind === "refund" ? "환불" : "결제 취소";
          const {blocked,remaining}=refundWindow(x,reversal?.status,now);
          const isRequester = reversal?.requesterUid === uid;
          const returning = ["cancellation", "refund"].includes(x.type);
          const outgoing = returning ? x.boothUid === uid : x.type === "topup_correction" || x.payerUid === uid;
          const detail = x.type === "topup_correction" ? x.memo : x.type === "adjustment" ? x.memo?.trim()
            : x.type === "reservation_payment" || (x.type === "payment" && x.amount === 0) ? x.memo?.trim() || types[x.type] : types[x.type];
          return (
          <div className="row history-row" key={x.id}>
            <div className={`icon ${x.type}`}>
              <Banknote />
            </div>
            <div className="history-details">
              <b>{x.boothName || types[x.type] || x.type}</b>
              {x.donationNo && <small>기부 번호 {x.donationNo} · 환불 불가</small>}
              {x.reservationNo && <small>영수증 번호 {x.reservationNo}</small>}
              {detail && <small>{detail}</small>}
              <small>{x.createdAt?.toDate?.().toLocaleString("ko-KR") || "처리 중"}</small>
            </div>
            <strong className={outgoing ? "minus" : "plus"}>
              {x.amount === 0 ? "" : outgoing ? "-" : "+"}
              {won(x.amount)}
            </strong>
            {x.payerUid===uid && blocked && <small className="consent-state">{blocked}</small>}
            {x.payerUid===uid && !reversal && remaining && <small className="consent-state">{remaining}</small>}
            {x.type === "reservation_payment" && x.payerUid === uid && !blocked && (reversal
              ? (reversal.status === "processing"
                ? <button className="secondary" onClick={()=>refundReservation(x.id)}>환불 처리 상태 다시 확인</button>
                : <small>{({awaiting_consent:"환불 요청 · 상점 승인 대기",approved:"환불 완료",declined:"환불 거절"})[reversal.status]}</small>)
              : <button className="secondary" onClick={() => refundReservation(x.id)}>예약 환불 요청</button>)}
            {canCancel && !x.nonRefundable && x.payerUid === uid && x.type === "payment" && !reversal && !blocked && <span className="transaction-actions"><button className="secondary" onClick={() => requestCancellation(x.id, "refund")}>환불 요청</button><button className="secondary" onClick={() => requestCancellation(x.id, "cancellation")}>결제 취소 요청</button></span>}
            {canCancel && !blocked && x.type === "payment" && reversal?.status === "awaiting_consent" && isRequester && <small className="consent-state">{label} · 상대방 동의 대기</small>}
            {canCancel && !blocked && x.type === "payment" && reversal?.status === "awaiting_consent" && !isRequester && <span className="transaction-actions"><button onClick={() => respondToCancellation(reversal, true)}>동의</button><button className="danger" onClick={() => respondToCancellation(reversal, false)}>거절</button></span>}
            {canCancel && x.type === "payment" && reversal?.status === "approved" && <small className="consent-state">{label} · 처리 완료</small>}
            {canCancel && x.type === "payment" && reversal?.status === "declined" && <small className="consent-state">{label} · {reversal.declineReason === "no_show" ? "미수령으로 자동 반려" : reversal.declineReason === "picked_up" ? "수령 완료로 처리 종료" : "거절"}</small>}
          </div>
        );
        })}
      </div>
    </section>
  );
}

import { httpsCallable } from "firebase/functions";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { friendlyError, won } from "../domain";
import { functions } from "../firebase";

export function DepositReview() {
  const [orders, setOrders] = useState([]), [reviews, setReviews] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const load = async () => {
    setBusy(true);
    try {
      const call = httpsCallable(functions, "listPendingTopUpOrdersV2", { limitedUseAppCheckTokens: true });
      const result = await call();
      setOrders(result.data?.orders || []);
      setReviews(result.data?.reviews || []);
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function confirmOrder(order) {
    if (!window.confirm(`${order.name} (${order.studentId || "학번 없음"})의 실제 입금 ${won(order.transferAmount)}을 은행 거래내역에서 직접 확인했습니까?\n확정 후에는 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P가 즉시 지급됩니다.`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "confirmTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ orderId: order.id, confirmedAmount: order.transferAmount });
      setMsg(result.data?.state === "expired_unpaid" ? "처리됨 · 기한 만료 (미지급)" : result.data?.state === "already_confirmed" ? "이미 처리된 충전 요청입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function extendOrder(order) {
    if (!window.confirm(`${order.name}의 고유 입금 금액 유효 시간을 한 번 연장합니까?`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "extendTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ orderId: order.id });
      setMsg(`${order.name}의 입금 기한을 ${new Date(result.data.expiresAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}까지 연장했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function resolveReview(review, decision) {
    const order = review.order;
    if (!order) return setMsg("이 알림에는 연결된 충전 요청이 없습니다. 은행 거래내역을 보관하고 기부 부스에 문의해 주세요.");
    const duplicate = decision === "duplicate";
    const prompt = duplicate
      ? `이 알림이 이미 지급된 ${won(review.amount)} 입금과 동일합니까? 포인트를 지급하지 않고 알림만 정리합니다.`
      : `${order.name} (${order.studentId || "학번 없음"})의 ${won(review.amount)} 입금을 은행 거래내역과 직접 대조했습니까?\n${decision === "distinct" ? "이미 지급된 거래와 별개인 새 입금이 확인된 경우에만 진행하세요." : "기한 내 입금 사실을 확인하세요."}\n확인하면 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급합니다.`;
    if (!window.confirm(prompt)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "resolveTopUpReviewV2", { limitedUseAppCheckTokens: true });
      const result = await call(duplicate ? { duplicateEventId: review.id, decision } : { eventId: review.id, decision });
      setMsg(result.data?.state === "duplicate" ? "중복 알림으로 처리했습니다. 포인트는 지급되지 않았습니다." :
        result.data?.state === "already_confirmed" ? "이미 처리된 입금 기록입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  return <section className="panel deposit-review">
    <div className="deposit-review-heading"><div><h2>입금 확인</h2><p>은행 거래내역의 입금 금액과 아래 고유 금액이 정확히 일치할 때만 확정하세요. 확정 처리는 감사 로그에 남으며 되돌릴 수 없습니다.</p></div><button className="secondary" disabled={busy} onClick={load}><RefreshCw /> 새로고침</button></div>
    {orders.length === 0 && !busy ? <p className="empty">확인할 보류 충전 요청이 없습니다.</p> : <div className="deposit-order-list">{orders.map((order) => <article className="deposit-order" key={order.id}><div><strong>{order.name}</strong><span>{order.studentId || "학번 미등록"}</span><small>지급 {Number(order.requestedPoints).toLocaleString("ko-KR")}P · 실제 입금 {won(order.transferAmount)} · 차감 {won(Number(order.subsidyAmount || 0))}</small><small>요청 시각 {order.createdAt ? new Date(order.createdAt).toLocaleString("ko-KR") : "확인 중"}</small><small>기한 {order.expiresAt ? new Date(order.expiresAt).toLocaleTimeString("ko-KR") : "확인 중"}{order.extensionCount ? " · 연장됨" : ""}</small></div><div className="deposit-order-actions"><button disabled={busy || order.needsReview} onClick={() => confirmOrder(order)}>{order.needsReview ? "아래 알림 검토 필요" : "입금 확인·지급"}</button><button className="secondary" disabled={busy || order.extensionCount === 1} onClick={() => extendOrder(order)}>1회 기한 연장</button></div></article>)}</div>}
    <div className="deposit-review-heading late-review-heading"><div><h3>입금 알림 검토</h3><p>여러 기기에서 받은 중복 의심 알림과 지연·미등록 앱 알림입니다. 은행 거래내역을 직접 대조한 뒤에만 지급하세요.</p></div></div>
    {reviews.length === 0 && !busy ? <p className="empty">검토할 입금 알림이 없습니다.</p> : <div className="deposit-order-list">{reviews.map((review) => <article className="deposit-order" key={review.id}><div><strong>{review.order?.name || "연결되지 않은 입금 알림"}</strong><span>{review.order?.studentId || review.senderName || "입금자 정보 없음"}</span><small>알림 금액 {won(review.amount)} · 알림 시각 {review.receivedAt ? new Date(review.receivedAt).toLocaleString("ko-KR") : "확인 불가"}</small><small>{review.order ? `지급 예정 ${Number(review.order.requestedPoints).toLocaleString("ko-KR")}P · 요청 상태 ${review.order.status === "expired" ? "만료" : review.order.status === "cancelled" ? "사용자 취소" : "대기"}` : "충전 요청 자동 연결 불가"}</small><small>출처 앱: {review.sourcePackage || "확인 불가"}</small><small>검토 사유: {review.reason === "possible_duplicate" ? "같은 금액의 이전 지급 건과 중복 의심" : review.reason === "unregistered_source" ? "등록되지 않은 앱" : review.reason === "system_closed" ? "운영 중지 중 접수된 입금" : review.reason === "order_expired" ? "알림 처리 시점에 주문이 만료됨" : review.reason === "topup_paused" ? "충전 중지 중 접수된 입금" : review.reason === "received_before_order" ? "주문 생성 전 알림" : "대기 주문을 찾지 못함"}</small></div><div className="deposit-order-actions">{review.reason === "possible_duplicate" ? <>
        <button className="secondary" disabled={busy || !review.order} onClick={() => resolveReview(review, "duplicate")}>중복 알림 · 미지급</button>
        <button disabled={busy || !review.order} onClick={() => resolveReview(review, "distinct")}>별도 입금 확인 후 지급</button>
      </> : <button disabled={busy || !review.order} onClick={() => resolveReview(review, "confirm")}>은행 내역 대조 후 지급</button>}</div></article>)}</div>}
    {busy && <p className="hint">충전 요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

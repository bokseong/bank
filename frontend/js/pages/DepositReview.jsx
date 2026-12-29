import { useActionProgress } from "../app/useActionProgress";
import {httpsCallable} from '../app/deviceCall';
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { friendlyError, won } from "../domain";
import { functions } from "../firebase";

import { depositCsv } from "../app/deposit-csv";

const reasons = {
  additional_deposit:"추가 입금 의심 · 별도 은행 대조 필요",
  deadline_elapsed:"입금 기한 만료 · 은행 내역 확인 전까지 금액 잠금",
  late_receipt:"만료 후 입금 알림 도착 · 중복 지급 여부 확인",
  reused_amount: "만료 후 재배정된 금액 · 입금 시각과 금액 확인 필요",
  possible_duplicate: "같은 금액의 이전 지급 건과 중복 의심",
  unregistered_source: "등록되지 않은 앱", system_closed: "운영 중지 중 접수된 입금",
  order_expired: "알림 처리 시점에 주문이 만료됨", topup_paused: "충전 중지 중 접수된 입금",
  received_before_order: "주문 생성 전 알림", received_after_deadline: "기한 후 알림",
  account_suspended: "입금 확인 시 계정 정지 · 지급 보류", role_changed: "충전 신청 후 등급 변경 · 지급 보류",
  invalid_order: "주문 금액 확인 필요", withdrawal_pending: "탈퇴 중이거나 계정 확인 필요"
};
const firstPage = {orders:[],reviews:[]};
export function DepositReview({fullAccess=false}) {
  const [orders, setOrders] = useState([]), [reviews, setReviews] = useState([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const [filter,setFilter]=useState(()=>new URLSearchParams(window.location.search).get("review"));
  const [draft,setDraft]=useState(""), [studentId,setStudentId]=useState("");
  const filtered=["new","held"].includes(filter);
  const [cursors,setCursors] = useState(firstPage), [info,setInfo] = useState({});
  useActionProgress(busy, "입금 내역을 확인하고 있어요");
  const load = async (page=firstPage, search=studentId, reviewFilter=filter) => {
    setBusy(true);
    try {
      const call = httpsCallable(functions, "listPendingTopUpOrdersV2", { limitedUseAppCheckTokens: true });
      const {data} = await call({reviewFilter,studentId:search,ordersAfter:page.orders.at(-1) || "",reviewsAfter:page.reviews.at(-1) || ""});
      if(search && (data.orders?.some(o=>o.studentId!==search) || data.reviews?.some(r=>r.order?.studentId!==search)))
        throw new Error("학번 검색 결과를 확인할 수 없습니다. 잠시 후 다시 조회하세요.");
      setOrders(data.orders || []);
      setReviews(data.reviews || []);
      setInfo(data);
      setCursors(page);
      setStudentId(search);
      setDraft(search);
      setFilter(reviewFilter);
      if(reviewFilter!==filter) {
        const url=new URL(window.location.href);
        if(reviewFilter) url.searchParams.set("review",reviewFilter);
        else url.searchParams.delete("review");
        window.history.replaceState(window.history.state,"",url);
      }
    } catch (error) { setDraft(studentId); setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  function searchFor(value,reviewFilter=filter) {
    if(busy) return;
    setMsg("");
    void load(firstPage,value,reviewFilter);
  }
  function pages(key) {
    const stack=cursors[key], next=info[key+"Next"];
    if (!stack.length && !next) return null;
    return <div className="deposit-review-heading">
      <button className="secondary" disabled={busy || !stack.length} onClick={()=>load({...cursors,[key]:stack.slice(0,-1)})}>이전</button>
      <span>{stack.length+1}페이지</span>
      <button className="secondary" disabled={busy || !next} onClick={()=>load({...cursors,[key]:[...stack,next]})}>다음</button>
    </div>;
  }
  async function download() {
    if(!window.confirm("입금 시각과 금액이 포함된 대조 자료입니다. 운영 담당자만 보관하세요. 대조액에는 미입금과 중복 의심 건도 포함됩니다."))return;
    setBusy(true);
    try {
      const call=httpsCallable(functions,"listPendingTopUpOrdersV2",{limitedUseAppCheckTokens:true});
      const rows=[];
      let after="";
      do {
        const {data}=await call({exportPage:true,after});
        if(!Array.isArray(data.rows))throw new Error("입금 대조 자료를 불러오지 못했습니다.");
        rows.push(...data.rows);
        after=data.next;
      }while(after);
      const url=URL.createObjectURL(new Blob([depositCsv(rows)],{type:"text/csv;charset=utf-8"}));
      const link=document.createElement("a");
      link.href=url;
      link.download="복성페이-입금대조-"+new Date(Date.now()+32400000).toISOString().slice(0,10)+".csv";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(error){setMsg(friendlyError(error));}
    finally{setBusy(false);}
  }
  async function markReview(review,decision) {
    const close=decision==="close";
    const reason=window.prompt(close ? "미지급 종결 사유를 입력하세요. 종결한 알림은 다시 지급할 수 없습니다." : "보류 사유를 입력하세요. 보류 중인 입금도 검토 목록에 남습니다.",review.note || "");
    if (reason===null) return;
    if (!reason.trim() || reason.trim().length>160) return setMsg("사유를 160자 이내로 입력하세요.");
    if (close && !window.confirm(`${won(review.amount)} 입금 알림을 포인트 지급 없이 종결할까요? 은행 거래내역을 먼저 확인하세요.`)) return;
    setBusy(true);
    try {
      const call=httpsCallable(functions,"resolveTopUpReviewV2",{limitedUseAppCheckTokens:true});
      const {data}=await call({decision,reviewEventId:review.id,receiptId:review.receiptId,reason:reason.trim()});
      setMsg(data.state==="held" ? "입금 알림을 보류했습니다." : "이 알림을 추가 지급 없이 종결했습니다.");
      await load();
    } catch(error) {setMsg(friendlyError(error));setBusy(false);}
  }
  useEffect(() => { void load(); }, []);
  async function confirmOrder(order) {
    if (!window.confirm(`${order.name} (${order.studentId || "학번 없음"})의 실제 입금 ${won(order.transferAmount)}을 은행 거래내역에서 직접 확인했습니까?\n확정 후에는 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P가 즉시 지급됩니다.`)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "confirmTopUpOrderV2", { limitedUseAppCheckTokens: true });
      const result = await call({ orderId: order.id, confirmedAmount: order.transferAmount });
      setMsg(result.data?.state === "cancelled_unpaid" ? "사용자 취소 · 포인트 미지급" : result.data?.state === "expired_unpaid" ? "처리됨 · 기한 만료 (미지급)" : result.data?.state === "already_confirmed" ? "이미 처리된 충전 요청입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  async function extendOrder(order) {
    if (!window.confirm(`${order.name}의 고유 입금 금액 유효 시간을 2분 연장합니까?`)) return;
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
    let confirmedAmount;
    if(review.reason==="deadline_elapsed") {
      const value=window.prompt("은행 알림이 없습니다. 은행 거래내역에서 실제 입금을 확인한 경우만 입금액을 숫자로 입력하세요.");
      if(value===null)return;
      confirmedAmount=Number(value.trim());
      if(confirmedAmount!==review.amount)return setMsg("입금액이 일치하지 않습니다.");
    }
    const prompt = duplicate
      ? `이 알림이 이미 지급된 ${won(review.amount)} 입금과 동일합니까? 포인트를 지급하지 않고 알림만 정리합니다.`
      : `${order.name} (${order.studentId || "학번 없음"})의 ${won(review.amount)} 입금을 은행 거래내역과 직접 대조했습니까?\n${decision === "distinct" ? "이미 지급된 거래와 별개인 새 입금이 확인된 경우에만 진행하세요." : "이전에 지급하지 않은 입금인지 확인하세요."}\n확인하면 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급합니다.`;
    if (!window.confirm(prompt)) return;
    setBusy(true); setMsg("");
    try {
      const call = httpsCallable(functions, "resolveTopUpReviewV2", { limitedUseAppCheckTokens: true });
      const result = await call(duplicate ? { duplicateEventId: review.id, decision } : { eventId: review.id, decision, receiptId:review.receiptId || null, ...(confirmedAmount && {confirmedAmount}) });
      setMsg(result.data?.state === "duplicate" ? "중복 알림으로 처리했습니다. 포인트는 지급되지 않았습니다." :
        result.data?.state === "already_confirmed" ? "이미 처리된 입금 기록입니다." : `${order.name} 계정에 ${Number(order.requestedPoints).toLocaleString("ko-KR")}P를 지급했습니다.`);
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  return <section className="panel deposit-review">
    <div className="deposit-review-heading"><div><h2>입금 확인 · {info.orderCount ?? orders.length}건</h2><p>은행 거래내역의 입금 금액과 아래 고유 금액이 정확히 일치할 때만 확정하세요. 확정 처리는 감사 로그에 남습니다.</p></div><button className="secondary" disabled={busy} onClick={()=>load()}><RefreshCw /> 새로고침</button></div>
    <form className="deposit-search" role="search" onSubmit={e=>{e.preventDefault();searchFor(draft);}}>
      <label>학번으로 입금 조회
        <input inputMode="numeric" autoComplete="off" placeholder="학번 4자리" maxLength={4}
          value={draft} disabled={busy} onChange={e=>setDraft(e.target.value.replace(/\D/g,"").slice(0,4))} />
      </label>
      <div className="deposit-order-actions">
        <button type="submit" disabled={busy || draft.length!==4}>조회</button>
        <button type="button" className="secondary" disabled={busy || (!draft && !studentId)} onClick={()=>searchFor("")}>초기화</button>
      </div>
      <p className="hint" role="status">{studentId ? studentId+" 학번의 신청과 연결된 알림만 표시합니다." : "전체 학번을 표시합니다."}</p>
    </form>
    {fullAccess && <button type="button" className="secondary" disabled={busy} onClick={download}>전체 입금 대조 CSV 다운로드</button>}
    {!filtered && <>{orders.length === 0 && !busy ? <p className="empty">확인할 보류 충전 요청이 없습니다.</p> : <div className="deposit-order-list">{orders.map((order) => <article className="deposit-order" key={order.id}><div><strong>{order.name}</strong><span>{order.studentId || "학번 미등록"}</span><small>지급 {Number(order.requestedPoints).toLocaleString("ko-KR")}P · 실제 입금 {won(order.transferAmount)} · 차감 {won(Number(order.subsidyAmount || 0))}</small><small>요청 시각 {order.createdAt ? new Date(order.createdAt).toLocaleString("ko-KR") : "확인 중"}</small><small>기한 {order.expiresAt ? new Date(order.expiresAt).toLocaleTimeString("ko-KR") : "확인 중"}{order.extensionCount ? " · 연장됨" : ""}</small></div><div className="deposit-order-actions"><button disabled={busy || order.accountBlocked || order.needsReview || order.collectorOnly} onClick={() => confirmOrder(order)}>{order.collectorOnly ? "입금 확인기 전용" : order.needsReview ? "아래 알림 검토 필요" : "입금 확인·지급"}</button><button className="secondary" disabled={busy || order.collectorOnly || order.extensionCount === 1} onClick={() => extendOrder(order)}>2분 연장</button></div></article>)}</div>}
    {pages("orders")}</>}
    <div className="deposit-filters" role="group" aria-label="검토 필터">
      <button type="button" className="secondary" disabled={busy} aria-pressed={!filtered} onClick={()=>searchFor(studentId,null)}>전체</button>
      <button type="button" className="secondary" disabled={busy} aria-pressed={filter==="new"} onClick={()=>searchFor(studentId,"new")}>신규 {info.newCount ?? "–"}</button>
      <button type="button" className="secondary" disabled={busy} aria-pressed={filter==="held"} onClick={()=>searchFor(studentId,"held")}>보류 {info.heldCount ?? "–"}</button>
    </div>
    <div className="deposit-review-heading late-review-heading">
      <div><h3>{filter==="new"?"새 입금 검토":filter==="held"?"보류 중":"입금 알림 검토"} · {info.reviewCount ?? reviews.length}건</h3>
      <p>주문이 연결된 알림부터 표시합니다. 보류한 알림은 목록 뒤에서 확인하세요. 주문이 연결되지 않았다면 은행 내역부터 대조하세요.</p></div>
    </div>
    {reviews.length === 0 && !busy ? <p className="empty">검토할 입금 알림이 없습니다.</p> : <div className="deposit-order-list">{reviews.map(review=>{
      const order=review.order, paid=order?.status==="paid";
      const canPay=!review.extraReview && review.reason!=="unregistered_source" && (review.reason!=="deadline_elapsed" || fullAccess) && order && !order.accountBlocked && !paid && (!order.collectorOnly || review.verifiedCollector);
      return <article className="deposit-order" key={review.id}>
        <div>
          <strong>{review.held && "보류 · "}{order?.name || "연결되지 않은 입금 알림"}</strong>
          {order?.studentId && <span>{order.studentId}</span>}
          {review.reason==="unregistered_source" && <small className="error">출처 미확인 · 이 알림으로는 지급할 수 없습니다.</small>}
          {review.extraReview && <small>해당 금액 잠금 중 · 실제 별도 입금이면 은행 내역과 기존 지급을 대조하고 별도 정산한 후 종결하세요.</small>}
          {review.relatedOrderId && <small style={{overflowWrap:"anywhere"}}>관련 신청 {review.relatedOrderId}</small>}
          {review.reason==="reused_amount" && <small>은행 내역에서 이전 신청 건과 입금 시각이 겹치는지 확인하세요.</small>}
          {review.reason==="deadline_elapsed" ? <small>입금 알림 없음 · 배정액 {won(review.amount)}</small> :
          <small>알림 금액 {won(review.amount)} · {review.receivedAt ? new Date(review.receivedAt).toLocaleString("ko-KR") : "시각 확인 불가"}</small>}
          {order?.expiresAt && <small>입금 기한 {new Date(order.expiresAt).toLocaleString("ko-KR")}</small>}
          <small>{order ? `${Number(order.requestedPoints).toLocaleString("ko-KR")}P · ${({expired:"만료",cancelled:"사용자 취소",paid:"이미 지급됨"})[order.status] || "대기"}` : "충전 요청 자동 연결 불가"}</small>
          <small>출처 앱 · {review.sourcePackage || "확인 불가"}</small>
          <small>{reasons[review.reason] || "대기 주문을 찾지 못함"}</small>
          {review.note && <small style={{overflowWrap:"anywhere"}}>보류 사유 · {review.note}</small>}
          {order?.accountBlocked && !paid && <small>현재 계정 상태 또는 등급으로는 지급할 수 없습니다. 계정 확인 후 새로고침하세요.</small>}
          {order?.collectorOnly && !review.verifiedCollector && !paid && <small>등록된 입금 확인기의 확인이 필요합니다.</small>}
        </div>
        <div className="deposit-order-actions">
          {canPay && (review.reason==="possible_duplicate" ? <>
            <button className="secondary" disabled={busy} onClick={()=>resolveReview(review,"duplicate")}>중복 알림 · 미지급</button>
            <button disabled={busy} onClick={()=>resolveReview(review,"distinct")}>별도 입금 확인 후 지급</button>
          </> : <button disabled={busy} onClick={()=>resolveReview(review,"confirm")}>은행 내역 대조 후 지급</button>)}
          <button className="secondary" disabled={busy} onClick={()=>markReview(review,"hold")}>{review.held ? "보류 사유 변경" : "보류"}</button>
          {(fullAccess || (!review.extraReview && (!order || paid))) && <button className="danger" disabled={busy} onClick={()=>markReview(review,"close")}>{paid ? "추가 지급 없이 종결" : "미지급 종결"}</button>}
        </div>
      </article>;
    })}</div>}
    {pages("reviews")}
    {busy && <p className="hint">충전 요청을 확인하는 중입니다…</p>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

import "../../css/reservation-details.css";

const payments = {
  paid: '결제 완료', free: '무료(0원)', pending: '미결제', onsite_unpaid: '현장 미결제',
  checkout_created: '결제 대기', refund_authorized: '환불 승인', refunded: '환불 완료',
};
const orderedTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'medium',
});

export function ReservationInfo({ row }) {
  return <dl className="order-info">
    {row.reservationNo && <><dt>예약 번호</dt><dd>{row.reservationNo}</dd></>}
    <dt>주문자</dt><dd>{row.name || '확인 불가'}</dd>
    <dt>상품</dt><dd>{row.menu || '확인 불가'}</dd>
    {Number.isFinite(row.totalPrice) && <><dt>주문 금액</dt><dd>{row.totalPrice.toLocaleString('ko-KR')}원</dd></>}
    <dt>결제 상태</dt><dd>{payments[row.paymentStatus] || (row.free ? '무료(0원)' : '확인 불가')}</dd>
    <dt>주문 시간 (KST)</dt><dd>{Number.isFinite(row.orderedAt) ? orderedTime.format(row.orderedAt) : '확인 불가'}</dd>
  </dl>;
}

export function ReservationDetails({ row, children }) {
  return <details className="order-details">
    <summary>{children}</summary>
    <ReservationInfo row={row}/>
  </details>;
}

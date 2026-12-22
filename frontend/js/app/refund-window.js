export function refundDeadline(sale) {
  if (!sale.pickupDeclined && sale.reservationStatus!=='picked_up') return 0;
  const until=sale.refundUntil ?? (sale.pickupAt?.toMillis?.() || 0)+600000;
  return Number.isFinite(Number(until)) ? Number(until) : 0;
}

export function refundWindow(sale,status,now) {
  if (sale.amount===0 && ['payment','reservation_payment'].includes(sale.type)) return {blocked:'0원 결제 · 환불 불가'};
  if (status==='declined' || status==='approved' || status==='processing') return {};
  if (sale.missed || sale.reservationStatus==='no_show') return {blocked:'미수령 · 일반 환불 불가'};
  if (status==='awaiting_consent' || (!sale.pickupDeclined && sale.reservationStatus!=='picked_up')) return {};
  const until=refundDeadline(sale);
  const left=Math.ceil((until-now)/1000);
  if (!(left>0)) return {blocked:'수령 완료 · 환불 요청 기한 종료'};
  return {remaining:'수령 완료 · 환불 요청 가능 '+Math.floor(left/60)+'분 '+String(left%60).padStart(2,'0')+'초'};
}

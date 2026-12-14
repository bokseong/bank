const states={paid:'지급',manual_paid:'수동 대조 지급',review_required:'검토 필요',held:'보류',duplicate:'중복',closed_unpaid:'미지급 종결'};
const time=ms=>ms?new Date(ms+9*3600000).toISOString().slice(0,19).replace('T',' '):'';
function cell(value) {
  const text=String(value??'').replace(/[\r\n\t]/g,' ');
  const safe=/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(text)?"'"+text:text;
  return '"'+safe.replaceAll('"','""')+'"';
}
export function depositCsv(rows) {
  const header=['등록 시각(KST)','알림 수신(KST)','상태','검토 구분','입금자 표시','대조액(원)','지급(P)','회수(P)','순지급(P)','신청 ID','거래 ID','검토 ID'];
  const data=rows.map(r=>[time(r.createdAt),time(r.receivedAt),states[r.state]||r.state,r.reason,r.sender,
    r.amount,r.credited,r.corrected,r.credited-r.corrected,r.orderId,r.transactionId,r.eventId]);
  return '\uFEFF'+[header,...data].map(row=>row.map(cell).join(',')).join('\r\n');
}

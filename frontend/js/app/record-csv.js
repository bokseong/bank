import { cell } from './deposit-csv';

const sources = {operations:'운영 설정', transactions:'거래', reservations:'예약', payments:'결제·환불 로그', ledger:'거래 원장'};
const logs = ['operations','transactions','reservations','payments'];
const sales = ['payment','reservation_payment','external_payment'];
const reversals = ['cancellation','refund'];
const credits = ['adjustment','topup','topup_correction'];
export const reports = {
  all: ['전체 로그', logs],
  sales: ['결제 내역 (0원 포함)', ['ledger'], sales],
  refunds: ['환불·결제 취소 내역', ['ledger'], reversals],
  credits: ['충전·정정 내역', ['ledger'], credits],
  ledger: ['전체 거래 원장', ['ledger']],
  payments: ['결제·환불 로그', ['payments']],
  operations: ['운영 설정 로그', ['operations']],
  transactions: ['거래 로그', ['transactions']],
  reservations: ['예약 로그', ['reservations']],
  reads: ['관리자 기록 열람 로그', ['operations'], ['audit_read']],
};
const labels = {create:'생성',update:'변경',delete:'삭제',audit_read:'기록 열람',payment:'결제',
  reservation_payment:'예약 결제',external_payment:'외부 결제',refund:'환불',cancellation:'결제 취소',
  topup:'자동 충전',adjustment:'수동 충전',topup_correction:'충전 정정',balance_forfeiture:'잔액 포기'};
const header=['시각(KST)','분류','행위','금액(원)','거래 ID','원거래 ID','예약 번호','주문 ID','부스명','부스 UID',
  '처리자','처리자 UID','대상자','대상자 UID','메모','종류','문서 경로','변경 항목','변경 전','변경 후','로그 ID'];
const line=values=>values.map(cell).join(',');
export function kst(ms) {
  return Number.isFinite(ms) ? new Date(ms+32400000).toISOString().slice(0,19).replace('T',' ') : '';
}

export async function recordCsv({report,from,to},fetchPage,progress,signal) {
  const [,categories,types]=reports[report];
  const parts=['\uFEFF'+line(header)];
  let count=0, scanned=0;
  for(const category of categories) {
    let before=null;
    do {
      signal.throwIfAborted();
      const page=await fetchPage({category,before,exportPage:true});
      signal.throwIfAborted();
      if (!Array.isArray(page?.rows) || !(page.next===null || (typeof page.next==='string' && page.next && page.next!==before)))
        throw new Error('기록 다운로드를 지원하는 서버 버전을 확인하세요.');
      const lines=[];
      for(const r of page.rows) {
        const action=r.action || r.event || r.type;
        const stamp=kst(r.at ?? Date.parse(r.atKst)), date=stamp.slice(0,10);
        if ((types && !types.includes(action)) || (from && date<from) || (to && (!date || date>to))) continue;
        lines.push(line([stamp,sources[category],labels[action] || action,r.amount,r.transactionId,r.originalTransactionId || r.paymentCode,
          r.reservationNo || r.reservationId,r.orderId || r.checkoutId || r.topUpOrderId,r.boothName,r.boothUid,
          r.actorName,r.actorUid || r.processedBy,r.userName || r.payerName,r.userUid || r.payerUid || r.uid,r.memo,
          r.collection || r.channel,r.documentPath,r.fields?.join(', '),JSON.stringify(r.before),JSON.stringify(r.after),r.id]));
      }
      if(lines.length) parts.push('\r\n'+lines.join('\r\n'));
      scanned+=page.rows.length;
      count+=lines.length;
      progress(scanned,count);
      before=page.next;
    } while(before);
  }
  return {count,blob:new Blob(parts,{type:'text/csv;charset=utf-8'})};
}

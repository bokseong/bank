import { cell } from './deposit-csv';

const sources = {operations:'운영 설정', transactions:'거래', reservations:'예약', payments:'결제·환불 로그', ledger:'거래 원장'};
const logs = ['operations','transactions','reservations','payments'];
const sales = ['payment','reservation_payment','external_payment'];
const reversals = ['cancellation','refund'];
const credits = ['adjustment','topup','topup_correction'];
export const reports = {
  all: ['전체 로그', logs],
  summary: ['부스별 정산 요약', ['ledger']],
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
  topup:'계좌 충전',adjustment:'수동 충전',topup_correction:'충전 정정',balance_forfeiture:'잔액 포기'};
const amounts=['결제액(P)','환불·취소액(P)','순매출(P)','실제 입금액(원)','추가 지급액(P)','지급(P)','회수(P)','순지급(P)'];
const header=['시각(KST)','분류','행위','거래 금액(P)','부스 ID','부스명',...amounts,'종류','작업 상태','조회 건수'];
const privateHeader=['거래 ID','원거래 ID','예약 번호','주문 ID','부스 UID','처리자','처리자 UID','대상자','대상자 UID',
  '메모','문서 경로','변경 항목','변경 전','변경 후','로그 ID','조회 조건'];
const line=values=>values.map(v=>typeof v==='number' && Number.isSafeInteger(v)?'"'+v+'"':cell(v)).join(',');
export function kst(ms) {
  return Number.isFinite(ms) ? new Date(ms+32400000).toISOString().slice(0,19).replace('T',' ') : '';
}

function totals(){
  return {orders:0,free:0,gross:0,refund:0,cash:0,bonus:0,credit:0,recovered:0,missing:0};
}
function add(t,r){
  if(sales.includes(r.type)){
    t.orders++;
    if(!r.amount)t.free++;
    t.gross+=r.amount;
  } else if(reversals.includes(r.type)) t.refund+=r.amount;
  else if(r.type==='topup_correction') t.recovered+=r.amount;
  else if(['adjustment','topup'].includes(r.type)){
    t.credit+=r.amount;
    if(r.type==='topup'){
      if(r.cashAmount==null) t.missing++;
      t.cash+=r.cashAmount??0;
      t.bonus+=r.subsidyAmount??0;
    }
  }
}

export async function recordCsv(options,fetchPage,progress,signal){
  const {id,report,minimal}=options;
  const records=[], booths=new Map(), groups=new Map(), total=totals();
  const summary=report==='summary';
  let cutoff;
  for(let seq=0;;seq++){
    signal.throwIfAborted();
    const page=await fetchPage({step:'page',id,seq,report,exportPage:true});
    signal.throwIfAborted();
    if(!Array.isArray(page?.rows)||typeof page.done!=='boolean'||!Number.isFinite(page.cutoff)||
        (seq && cutoff!==page.cutoff)) throw new Error('기록 조회 기준이 변경됐습니다. 다시 시작하세요.');
    cutoff=page.cutoff;
    for(const [uid,code,name] of page.booths||[]) booths.set(uid,{code,name});
    for(const r of page.rows){
      const booth=booths.get(r.boothUid);
      const code=booth?.code || (r.boothUid==='reservation-system'?'council':'');
      const name=booth?.name || r.boothName || '';
      const action=r.action || r.event || r.type;
      const at=r.at??Date.parse(r.atKst);
      const t=totals(), isLedger=page.category==='ledger';
      const paymentLog=page.category==='payments' && Number.isSafeInteger(r.amount);
      if(paymentLog) add(t,{...r,type:action});
      if(isLedger){
        if(!Number.isSafeInteger(r.amount)) throw new Error('거래 금액이 누락됐습니다. 원장을 확인하세요.');
        add(t,r);add(total,r);
        if(summary){
          const key=r.boothUid || name;
          if(!groups.has(key)) groups.set(key,{code,name,...totals()});
          add(groups.get(key),r);
        }
      }
      const money=isLedger||paymentLog?[t.gross,t.refund,t.gross-t.refund,r.cashAmount,r.subsidyAmount,t.credit,t.recovered,t.credit-t.recovered]:Array(amounts.length).fill('');
      const fields=[kst(at),sources[page.category]||page.category,labels[action]||action,r.amount,code,name,...money,
        r.collection||r.channel,r.status,r.count];
      if(!minimal) fields.push(r.transactionId,r.originalTransactionId||r.paymentCode,r.reservationNo||r.reservationId,
        r.orderId||r.checkoutId||r.topUpOrderId,r.boothUid,r.actorName,r.actorUid||r.processedBy,r.userName||r.payerName,
        r.userUid||r.payerUid||r.uid,r.memo,r.documentPath,r.fields?.join(', '),JSON.stringify(r.before),JSON.stringify(r.after),r.id,
        r.report && JSON.stringify({report:r.report,from:r.from,to:r.to,studentId:r.studentId,boothId:r.boothId,minimal:r.minimal}) );
      records.push({at:at||0,fields});
    }
    if(page.count!==records.length) throw new Error('조회 건수가 일치하지 않습니다.');
    progress(records.length);
    if(page.done) break;
  }
  let rows;
  if(summary){
    const values=t=>[t.code||'미연결',t.name,t.orders,t.free,t.gross,t.refund,t.gross-t.refund];
    rows=[['부스 ID','부스명','결제 건수','무료 결제 건수',...amounts.slice(0,3)],
      ...[...groups.values()].sort((a,b)=>a.code.localeCompare(b.code)).map(values),values({...total,code:'합계',name:''})];
  }else{
    records.sort((a,b)=>b.at-a.at);
    rows=[[...header,...(minimal?[]:privateHeader)],...records.map(r=>r.fields)];
  }
  return {count:records.length,cutoff,total,preview:rows.slice(1,4).map(r=>r.slice(0,4)),
    blob:new Blob(['\uFEFF'+rows.map(line).join('\r\n')],{type:'text/csv;charset=utf-8'})};
}

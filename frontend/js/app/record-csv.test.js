import {expect,it} from 'vitest';
import {recordCsv,kst} from './record-csv';

const run=(report,rows,minimal=false)=>recordCsv({report,minimal},async()=>({
  rows,category:'ledger',done:true,count:rows.length,cutoff:5000,booths:[['b','booth-3124','행사']]
}),()=>{},new AbortController().signal);
const sales=[
  {type:'payment',amount:0,at:1000,boothUid:'b',memo:' =SUM(1,2)"\n',privateToken:'hidden'},
  {type:'reservation_payment',amount:5000,at:3000,boothUid:'b',payerUid:'private-payer'},
  {type:'refund',amount:1500,at:2000,boothUid:'b'},
  {type:'cancellation',amount:500,at:4000,boothUid:'b'}
];
it('keeps free payments, subtracts refunds, sorts, preserves Korean dates and escapes formulas',async()=>{
  const {count,blob,total}=await run('ledger',sales);
  expect(count).toBe(4);
  expect(total.gross-total.refund).toBe(3000);
  expect(kst(Date.parse('2026-12-28T15:00:00Z'))).toBe('2026-12-29 00:00:00');
  expect([...new Uint8Array(await blob.arrayBuffer()).slice(0,3)]).toEqual([239,187,191]);
  const text=await blob.text();
  expect(text.split('\r\n')).toHaveLength(5);
  expect(text.split('\r\n')[1]).toContain('"결제 취소"');
  expect(text).toContain('"-1500"');
  expect(text).toContain("' =SUM(1,2)");
  expect(text).not.toContain('hidden');
});
it('splits cash, bonus, credited points and corrections',async()=>{
  const {total,blob}=await run('credits',[{type:'topup',amount:5000,cashAmount:4976,subsidyAmount:24},
    {type:'topup_correction',amount:500},{type:'adjustment',amount:2000}]);
  expect(total).toMatchObject({cash:4976,bonus:24,credit:7000,recovered:500});
  expect(await blob.text()).toContain('"4976","24","5000"');
});
it('groups settlements by merchant and omits private fields on request',async()=>{
  const summary=await run('summary',sales);
  expect(await summary.blob.text()).toContain('"booth-3124","행사","2","1","5000","2000","3000"');
  expect(await (await run('ledger',sales,true)).blob.text()).not.toMatch(/private-payer|UID|SUM|메모/);
});
it('refuses incomplete or inconsistent pages',async()=>{
  await expect(recordCsv({},async()=>({rows:[]}),()=>{},new AbortController().signal)).rejects.toThrow();
});

it('exports approved identifiers only in detailed access files',async()=>{
  const row={at:1000,action:'web_access',userName:'sample',userUid:'private-id',accessEmail:'user@example.org',accessIp:'192.0.2.1'};
  for(const report of ['all','combined','access']){
    for(const minimal of [true,false]){
      const result=await recordCsv({report,minimal},async()=>({
        rows:[row],category:'access',done:true,count:1,cutoff:2000
      }),()=>{},new AbortController().signal);
      const text=await result.blob.text();
      expect(text).not.toContain(row.accessIp);
      expect(text).not.toContain('접속 IP');
      for(const value of [row.userName,row.userUid,row.accessEmail]) expect(text.includes(value)).toBe(!minimal);
    }
  }
});
it('fills blank log cells with a dash while preserving zero and false',async()=>{
  const result=await recordCsv({report:'cloud'},async()=>({
    category:'cloud',done:true,count:1,cutoff:3000,
    rows:[{service:'  ',severity:'',status:null,method:false,latency:0,ip:"192.0.2.1"}]
  }),()=>{},new AbortController().signal);
  expect((await result.blob.text()).split('\r\n')[1]).toBe('"-","-","-","-","false","-","0"');
});
it('passes cloud pagination in memory and exports HTTP columns',async()=>{
  const result=await recordCsv({report:'cloud'},async({seq,continuation})=>{
    expect(continuation).toBe(seq?'opaque':undefined);
    return {rows:seq?[{at:1000,service:'demo',severity:'ERROR',status:403,memo:'hidden'}]:[],
      continuation:seq?undefined:'opaque',category:'cloud',done:!!seq,count:seq,cutoff:3000};
  },()=>{},new AbortController().signal);
  const csv=await result.blob.text();
  expect(csv).toContain('"시각(KST)","서비스","심각도","HTTP 상태"');
  expect(csv).toContain('"demo","ERROR","403"');
  expect(csv).not.toMatch(/opaque|hidden/);
});
it('labels combined sources and counts the ledger sale only once',async()=>{
  const result=await recordCsv({report:'combined'},async({seq})=>({
    category:seq?'payments':'ledger',rows:[{at:1000,type:'payment',amount:500}],
    done:seq===1,count:seq+1,cutoff:2000
  }),()=>{},new AbortController().signal);
  expect(result.count).toBe(2);
  expect(result.total.gross).toBe(500);
  const text=await result.blob.text();
  expect(text).toContain('Firestore · 거래 원장');
  expect(text).toContain('RTDB · 결제·환불 로그');
});
it('includes repeated access in both the access and full reports',async()=>{
  const row={at:2000,action:'web_access',accessRole:'admin2',method:'passkey'};
  for(const report of ['all','access']){
    const result=await recordCsv({report,minimal:true},async()=>({
      rows:[row,row],category:'access',done:true,count:2,cutoff:3000
    }),()=>{},new AbortController().signal);
    expect((await result.blob.text()).match(/회원 접속 · 축준위 · 패스키/g)).toHaveLength(2);
  }
});
it('validates raw cumulative counts before excluding receipts and keeps the last description column',async()=>{
  const pages=[
    [{collection:'devices',after:{status:403},at:1}],
    [{collection:'users',fields:['role'],after:{role:'admin2'},at:2}]
  ];
  const load=(includeTechnical,count=2)=>recordCsv({report:'all',includeTechnical},async({seq})=>({
    category:'operations',rows:pages[seq],count:seq?count:1,done:!!seq,cutoff:10
  }),()=>{},new AbortController().signal);
  await expect(load(false,1)).rejects.toThrow('조회 건수');
  const result=await load(false);
  expect(result).toMatchObject({excluded:1,count:1});
  const text=await result.blob.text();
  expect(text).toContain('"조회 조건","설명"');
  expect(text).toContain('자동 또는 미확인');
  expect(text).toContain('회원 등급 부여');
  expect(text).not.toContain('devices');
  const full=await load(true);
  expect(full).toMatchObject({excluded:0,count:2});
  expect(await full.blob.text()).toContain('푸시 발송 실패 (HTTP 403)');
});

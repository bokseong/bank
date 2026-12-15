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

import {expect,it} from 'vitest';
import {recordCsv} from './record-csv';

const run=(options,fetchPage)=>recordCsv(options,fetchPage,()=>{},new AbortController().signal);
it('includes only sales on the selected Korean date, preserves zero, escapes formulas and paginates',async()=>{
  const at=Date.parse('2026-12-28T15:00:00Z');
  const sale={type:'payment',amount:0,at,memo:' =SUM(1,2)"\n',privateToken:'hidden'};
  const {count,blob}=await run({report:'sales',from:'2026-12-29',to:'2026-12-29'},async ({before})=>before
    ? {rows:[{...sale,type:'reservation_payment',at:at+86399999},{...sale,at:at+86400000}],next:null}
    : {rows:[sale,{...sale,type:'refund'},{...sale,at:at-1}],next:'key'});
  expect(count).toBe(2);
  expect([...new Uint8Array(await blob.arrayBuffer()).slice(0,3)]).toEqual([239,187,191]);
  const text=await blob.text();
  expect(text.split('\r\n')).toHaveLength(3);
  expect(text).toContain('2026-12-29 00:00:00');
  expect(text).toContain('"0"');
  expect(text).toContain("' =SUM(1,2)");
  expect(text).not.toContain('hidden');
});
it('exports all four log groups and refuses incomplete responses',async()=>{
  const seen=[];
  const {count}=await run({report:'all'},async ({category})=>{
    seen.push(category);
    return {rows:[{action:'create',fields:['amount'],after:{amount:0}}],next:null};
  });
  expect(count).toBe(4);
  expect(seen).toEqual(['operations','transactions','reservations','payments']);
  await expect(run({report:'all'},async()=>({rows:[]}))).rejects.toThrow();
});

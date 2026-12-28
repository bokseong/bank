import test from 'node:test';
import assert from 'node:assert/strict';
import { priceLine } from '../../functions/bank/booth-products.js';
import { joinBooth, createBookingTicket, ticketDetails } from '../../functions/bank/booth-wait.js';
import { dueTimes, extraTimes, preference } from '../../functions/bank/wait-policy.js';

test('현장 결제와 예약은 접수순이며 진행 중인 현장 추가 결제는 한 팀이다', async ()=>{
  const booth={name:'체험 부스',lastNumber:0};
  const records=new Map();
  const ref={id:'booth-3124',firestore:{doc:()=>ref},collection:collection=>({doc:id=>({id,path:collection+'/'+id})})};
  const snap=doc=>({id:doc.id,exists:records.has(doc.path),ref:doc,get:key=>records.get(doc.path)?.[key]});
  const tx={get:snap,getAll:(...docs)=>docs.map(snap),create:(doc,v)=>{assert.ok(!records.has(doc.path));records.set(doc.path,v);},
    set:(doc,v)=>records.set(doc.path,v),update:(doc,v)=>Object.assign(doc===ref ? booth : records.get(doc.path),v)};
  const join=uid=>joinBooth(tx,ref,booth,uid,uid,[],{lookup:snap,existing:snap});
  const book=uid=>createBookingTicket(tx,ref,booth,uid,uid,[]);
  assert.deepEqual(book('A'),{rowId:'booth-3124-0001',number:1,status:'waiting'});
  assert.deepEqual(join('B'),{rowId:'booth-3124-0002',number:2,status:'preparing'});
  assert.equal(book('C').number,3);
  assert.equal(join('B').number,2);
  records.get('tickets/booth-3124-0002').status='picked_up';
  assert.equal(join('B').number,4);
  assert.equal(join('B').rowId,'booth-3124-0004');
  assert.equal(booth.lastNumber,4);
});

test('알림 시점은 1팀 전·내 차례·부스가 정한 팀 수뿐이다',()=>{
  assert.deepEqual(extraTimes([37,4,37,8]),[37,8,4]);
  for(const n of [-2,0,1,1.5,'4']) assert.throws(()=>extraTimes([n]));
  assert.deepEqual(dueTimes(1,2,[]),[1]);
  assert.deepEqual(dueTimes(0,1,[1]),[0]);
  assert.deepEqual(dueTimes(0,0,[1,0]),[]);
  assert.deepEqual(dueTimes(2,6,[]),[]);
  assert.deepEqual(dueTimes(1,null,[]),[1]);
});
test('부스가 지정한 팀 수를 통과해도 한 번만 알리고 내 차례 알림을 유지한다',()=>{
  assert.deepEqual(dueTimes(5,6,[],5),[5]);
  assert.deepEqual(dueTimes(4,6,[],5),[5]);
  assert.deepEqual(dueTimes(1,2,[5],5),[]);
  assert.deepEqual(dueTimes(0,1,[5,1],5),[0]);
  assert.deepEqual(dueTimes(0,0,[5,1,0]),[]);
});

test('전체 설정 상속 및 부스별 예외',()=>{
  const settings={enabled:true,extra:[9],booths:{a:{enabled:false,extra:[]},b:{enabled:true,extra:[15,4]}}};
  assert.deepEqual(preference(settings,'new'),{enabled:true,extra:[9]});
  assert.equal(preference(settings,'a').enabled,false);
  assert.deepEqual(preference(settings,'b').extra,[15,4]);
});

test('예약 상세는 선택한 옵션과 수량을 보존하고 0원과 미결제를 구분한다', () => {
  const product = {name:'키링',price:0,optionGroups:[{options:[{name:'파랑',extra:0},{name:'빨강',extra:500}]}]};
  const blue = {...priceLine(product, [[0]]), quantity:1};
  const red = {...priceLine(product, [[1]]), quantity:2};
  const row = {source:'onsite',items:[blue]};
  assert.equal(ticketDetails(row).paymentStatus,'free');
  assert.equal(ticketDetails({...row,paymentStatus:'onsite_unpaid'}).paymentStatus,'onsite_unpaid');
  const details = ticketDetails({...row,items:[blue,red]});
  assert.equal(details.menu,'키링 (파랑) ×1, 키링 (빨강) ×2');
  assert.equal(details.totalPrice,1000);
  assert.equal(details.paymentStatus,'paid');
});

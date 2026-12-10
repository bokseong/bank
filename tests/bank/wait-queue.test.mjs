import test from 'node:test';
import assert from 'node:assert/strict';
import { joinBooth } from '../../functions/bank/booth-wait.js';
import { dueTimes, extraTimes, preference } from '../../functions/bank/wait-policy.js';

test('현장 결제와 예약은 접수순이며 재결제·재시도는 한 팀이다', async ()=>{
  const booth={name:'체험 부스',lastNumber:0};
  const records=new Map();
  const ref={firestore:{doc:()=>ref},collection:collection=>({doc:id=>({id,path:collection+'/'+id})})};
  const snap=doc=>({exists:records.has(doc.path),ref:doc,get:key=>records.get(doc.path)?.[key]});
  const tx={get:snap,getAll:(...docs)=>docs.map(snap),create:(doc,v)=>{assert.ok(!records.has(doc.path));records.set(doc.path,v);},
    set:(doc,v)=>records.set(doc.path,v),update:(doc,v)=>Object.assign(doc===ref ? booth : records.get(doc.path),v)};
  const join=(uid,id,source)=>joinBooth(tx,ref,booth,uid,uid,id,source);
  assert.deepEqual(await join('A','r1','reservation'),{number:1,status:'preparing'});
  assert.deepEqual(await join('B','q1','onsite'),{rowId:'q1',number:2,status:'preparing'});
  assert.equal((await join('C','r2','reservation')).number,3);
  assert.equal((await join('A','q2','onsite')).number,1);
  assert.equal((await join('B','q1','onsite')).number,2);
  records.get('tickets/q1').status='picked_up';
  assert.equal((await join('B','q3','onsite')).number,4);
  assert.equal((await join('B','q1','onsite')).number,2);
  assert.equal(booth.lastNumber,4);
});

test('필수 시점과 사용자가 입력한 임의의 복수 시점',()=>{
  assert.deepEqual(extraTimes([37,4,37,8]),[37,8,4]);
  for(const n of [-2,0,1,1.5,'4']) assert.throws(()=>extraTimes([n]));
  assert.deepEqual(dueTimes(1,2,[],[]),[1]);
  assert.deepEqual(dueTimes(0,1,[],[1]),[0]);
  assert.deepEqual(dueTimes(0,0,[],[1,0]),[]);
  assert.deepEqual(dueTimes(2,6,[5,3],[]).sort(),[3,5]);
  assert.deepEqual(dueTimes(2,null,[5,3],[]),[]);
  assert.deepEqual(dueTimes(1,null,[],[]),[1]);
});
test('반 부스의 회차당 팀 수에서 한 번만 준비 알림을 보낸다',()=>{
  assert.deepEqual(dueTimes(6,7,[],[],5),[]);
  assert.deepEqual(dueTimes(5,6,[5],[],5),[5]);
  assert.deepEqual(dueTimes(5,5,[5],[5],5),[]);
  assert.deepEqual(dueTimes(4,6,[],[],5),[5]);
  assert.deepEqual(dueTimes(1,2,[],[5],5),[1]);
  assert.deepEqual(dueTimes(0,1,[],[5,1],5),[0]);
  assert.deepEqual(dueTimes(1,2,[],[],1),[1]);
  assert.deepEqual(dueTimes(5,6,[],[],null),[]);
});

test('전체 설정 상속 및 부스별 예외',()=>{
  const settings={enabled:true,extra:[9],booths:{a:{enabled:false,extra:[]},b:{enabled:true,extra:[15,4]}}};
  assert.deepEqual(preference(settings,'new'),{enabled:true,extra:[9]});
  assert.equal(preference(settings,'a').enabled,false);
  assert.deepEqual(preference(settings,'b').extra,[15,4]);
});

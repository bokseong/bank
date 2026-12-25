import {ticketInfo} from '../../frontend/public/reservation/js/shared.js';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const file=readFileSync(new URL('../../frontend/public/reservation/js/customer.js',import.meta.url),'utf8');
const source=file.slice(file.indexOf('const STORAGE_KEY'));
const flush=()=>new Promise(resolve=>setImmediate(resolve));

async function page(load) {
  let calls=0;
  const timers=new Map(),nodes={},listeners={};
  const qs=id=>nodes[id]??={dataset:{},addEventListener(){},removeAttribute(){}};
  const key='bokseong-reservation-sessions-v2:demo';
  const storage=new Map([[key,JSON.stringify([{reservationId:'test-order',token:'mock'}])]]);
  const listen=(type,handler)=>{listeners[type]=handler;};
  const ctx={
    withProgress:async (_label,work)=>work(),
    bankAuth:{currentUser:{uid:'demo'}},functions:{},ensureAppCheck:async()=>{},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    httpsCallable:(_,name)=>async()=>{
      if(name==='getMemberSession')return {data:{profile:{canReserve:true}}};
      if(name==='getPublicSettings')return {data:{acceptingNow:true,waitingTeams:0}};
      if(name==='getCustomerReservation')return {data:{reservation:{id:'test-order',reservationNo:'R-1234',...await load(++calls)}}};
      throw Error(name);
    },
    document:{hidden:false,addEventListener:listen},window:{addEventListener:listen},navigator:{onLine:true},
    performance,show:(node,visible)=>node.visible=visible,watchReservationHours:()=>()=>{},
    qs,ticketInfo,escapeHtml:s=>s,reservationHours:()=>'',showToast:()=>{},friendlyError:e=>{throw e;},
    setTimeout:(fn,ms)=>{timers.set(fn,ms);return fn;},clearTimeout:fn=>timers.delete(fn),
    clearInterval:()=>{},setInterval:()=>{}
  };
  await vm.runInNewContext(source,ctx);
  await flush();
  return {qs,ctx,listeners,timers,calls:()=>calls,saved:()=>storage.has(key)};
}

test('expired checkout removes only the local pending session and stops polling', async()=>{
  const p=await page(()=>({currentStatus:'expired'}));
  assert.equal(p.qs('#new-reservation').visible,true);
  assert.equal(p.qs('#expired-checkout').visible,true);
  assert.equal(p.qs('#reservation-view').visible,false);
  assert.equal(p.saved(),false);
  p.listeners.visibilitychange();
  assert.equal(p.calls(),1);
  assert.equal(p.timers.size,0);
});
test('checkout already committed but waiting for the reservation callback has no pay button',async()=>{
  const p=await page(()=>({currentStatus:'payment_pending',confirmingPayment:true}));
  assert.equal(p.qs('#pay-button').visible,false);
  assert.equal(p.qs('#status-label').textContent,'결제 완료');
});
test('visible polling adapts to queue depth, pauses in background and drops overlapping refreshes',async()=>{
  for(const [ahead,delay] of [[10,30000],[9,15000],[3,15000],[2,5000],[1,5000],[0,3000]]) {
    const p=await page(()=>({currentStatus:'waiting',teamsAhead:ahead}));
    assert.deepEqual([...p.timers.values()],[delay]);
    p.qs('#ticket-detail').open=true;
    p.ctx.document.hidden=true;
    p.listeners.visibilitychange();
    assert.equal(p.timers.size,0);
    p.listeners.online();
    assert.equal(p.calls(),1);
    p.ctx.document.hidden=false;
    p.listeners.visibilitychange();
    p.listeners.online();
    await flush();
    assert.equal(p.calls(),2);
    assert.equal(p.qs('#ticket-detail').open,true);
    assert.equal(p.timers.size,1);
  }
});

test('예약 상세에는 전체 수량, 한국 시간과 실제 결제 상태만 표시한다', () => {
  const data = {studentName:'<테스트>', items:[{name:'메뉴 A',quantity:1},{name:'메뉴 B',quantity:2}],
    menuPrice:5000, currentStatus:'waiting', paymentStatus:'onsite_unpaid', createdAt:'2026-12-24T00:07:31Z'};
  const html = ticketInfo(data);
  for (const text of ['&lt;테스트&gt;', '메뉴 A ×1', '메뉴 B ×2', '5,000원', '현장 미결제', '09:07:31']) assert.ok(html.includes(text),text);
  assert.match(ticketInfo({...data, paymentStatus:'paid'}), /결제 완료/);
  assert.match(ticketInfo({...data, paymentStatus:'checkout_created', confirmingPayment:true}), /결제 완료 · 대기열 등록 중/);
  assert.ok(ticketInfo({...data, menuPrice:0, paymentStatus:'paid'}).includes('무료(0원)'));
  assert.match(ticketInfo({...data, menuPrice:0}), /현장 미결제/);
  assert.doesNotMatch(ticketInfo({}), /결제 완료/);
});

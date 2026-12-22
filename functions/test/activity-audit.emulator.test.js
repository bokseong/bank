import test from 'node:test';
import assert from 'node:assert/strict';
import {getDatabase} from 'firebase-admin/database';
import {getFirestore} from 'firebase-admin/firestore';
import {auditBankWrites, listActivityLogs} from '../bank/index.js';

test('감사 로그 분류, 중복 전달, 비공개 필드, 1급 관리자 열람', async t => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const db = getDatabase();
  t.after(() => db.goOffline());
  async function deliver(handler, path, old, next) {
    const snapshot = value => ({exists: value !== null, ref: {path}, data: () => value});
    await handler.run({id:path, source:'demo', time:'2026-01-01T00:00:00Z',
      data:{before:snapshot(old),after:snapshot(next)}});
  }
  const accounts = getFirestore().collection('users');
  await accounts.doc('2026').set({uid:'audit-test-payer',name:'결제 학생',role:'member',status:'active'});
  await accounts.doc('_directory/profileIds/audit-test-payer').set({profileId:'2026'});
  await accounts.doc('admin').set({name:'운영 관리자',role:'admin1',status:'active'});
  const payment = {amount:1000,type:'payment',payerUid:'audit-test-payer'};
  await deliver(auditBankWrites, 'bank/ledger/transactions/test', null, payment);
  await deliver(auditBankWrites, 'bank/ledger/transactions/test', null, payment);
  const reservation = {currentAction:'apply',lastEventId:'H-0001',actionVersion:1,reservationNo:'R-0001',
    currentStatus:'waiting',customerTokenHash:'sensitive-example',customerUid:'student',studentName:'예약 학생',handledBy:'student'};
  await deliver(auditBankWrites, 'reservation/council/tickets/item', null, reservation);
  await deliver(auditBankWrites, 'reservation/council/tickets/item', reservation, {...reservation,relookupCount:1});
  await deliver(auditBankWrites, 'reservation/council/settings/event', {}, {updatedAt:1,updatedBy:'admin',operationKind:'settings'});
  for (const path of ['info/banners','bank/topup','reservation/council','info/booths','info/settings']) {
    await deliver(auditBankWrites,path,null,{version:2});
    await deliver(auditBankWrites,path,null,{version:2});
  }
  const logs = (await db.ref('audit').get()).val();
  for (const path of ['info/banners','bank/topup','reservation/council','info/booths','info/settings']) {
    const entries=Object.values(logs.operations.entries).filter(row=>row.documentPath===path);
    assert.equal(entries.length,1);
    assert.equal(entries[0].collection,path.split('/')[0]);
  }
  assert.equal(Object.keys(logs.transactions.entries).length,1);
  assert.equal(Object.keys(logs.reservations.entries).length,1);
  assert.equal(logs.reservations.history['H-0001'].type,'apply');
  assert.equal(Object.values(logs.operations.history)[0].actorUid,'admin');
  assert.equal(Object.values(logs.operations.history)[0].actorNameSnapshot,'운영 관리자');
  assert.equal(logs.reservations.history['H-0001'].occurredAtKst,'2026-01-01T09:00:00.000+09:00');
  assert.equal(logs.reservations.history['H-0001'].userName,'예약 학생');
  assert.ok(!JSON.stringify(logs).includes('sensitive-example'));

  await accounts.doc('member').set({role:'member',status:'active'});
  const request = uid => ({auth:{uid,token:{email_verified:true}},data:{category:'transactions'}});
  await assert.rejects(listActivityLogs.run(request('member')), {code:'permission-denied'});
  const {rows} = await listActivityLogs.run(request('admin'));
  assert.equal(rows.length,1);
  assert.equal(rows[0].after.amount,1000);
  assert.equal(rows[0].actorUid,'audit-test-payer');
  assert.equal(rows[0].actorName,'결제 학생');
  assert.equal(rows[0].atKst,'2026-01-01T09:00:00.000+09:00');
  assert.equal(rows[0].documentPath,'bank/ledger/transactions/test');
  assert.equal(rows[0].firestoreDatabase,'(default)');
  const boothPath = 'info/booths/items/booth-2111';
  const old = {products:[{name:'Cookie',price:300}], updatedBy:'admin', operatorChangedAt:1};
  await deliver(auditBankWrites,boothPath,old,{...old,products:[{name:'Cookie',price:500}],operatorChangedAt:2});
  await deliver(auditBankWrites,'bank/checkout/orders/private-qr-code',null,{status:'pending',token:'private-token'});
  const operations = (await db.ref('audit/operations/entries').get()).val();
  const booth = Object.values(operations).find(row=>row.documentPath===boothPath);
  assert.equal(booth.actorName,'운영 관리자');
  assert.equal(booth.before.products[0].price,300);
  assert.equal(booth.after.products[0].price,500);
  const redacted = (await db.ref('audit/transactions/entries').get()).val();
  const order = Object.values(redacted).find(row=>row.collection==='orders');
  assert.match(order.documentPath,/^bank\/checkout\/orders\/id-[a-f0-9]+$/);
  assert.ok(!JSON.stringify(redacted).includes('private-token'));
  assert.equal(Object.values(operations).filter(row=>row.action==='audit_read' && row.actorUid==='admin' && row.actorName==='운영 관리자' && row.atKst.endsWith('+09:00')).length,1);
});

test('CSV pages require grade 1, preserve free sales, and merge old and current payment logs',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const rt=getDatabase(), db=getFirestore();
  rt.goOnline();
  t.after(()=>rt.goOffline());
  const initial=Math.floor(Date.now()/1000)-30;
  const request=(data,uid='csv-admin1',auth_time=initial)=>listActivityLogs.run({auth:{uid,token:{email_verified:true,auth_time}},data:{exportPage:true,...data}});
  const begin=async(report,filters={},uid)=>(await request({step:'begin',report,...filters},uid)).id;
  async function read(report,next=null,uid,filters={}){
    const id=next?.id||await begin(report,filters,uid), seq=next?.seq||0;
    const result=await request({step:'page',id,seq},uid,Math.floor(Number(id.split('-')[0])/1000));
    return {...result,id,next:result.done?null:{id,seq:seq+1}};
  }
  for(const role of ['admin1','admin2','admin3','member']){
    await db.doc('users/csv-'+role).set({role,status:'active'});
    if(role!=='admin1') await assert.rejects(read('ledger',null,'csv-'+role),{code:'permission-denied'});
  }
  await assert.rejects(read('../users'),{code:'invalid-argument'});
  const challenge=await begin('operations');
  await assert.rejects(request({step:'page',seq:0,id:challenge}),{code:'failed-precondition'});
  await assert.rejects(begin('ledger',{from:'2026-02-30'}),{code:'invalid-argument'});
  const changes={};
  for(let i=0;i<205;i++) changes['csv-'+i]={action:'update',at:i+1};
  await rt.ref('audit/reservations/entries').update(changes);
  const first=await read('reservations');
  await rt.ref('audit/reservations/entries/during').set({action:'create',at:first.cutoff+1});
  assert.equal(first.rows.length,200);
  const second=await read('reservations',first.next);
  assert.equal(second.next,null);
  assert.ok(!second.rows.some(r=>r.id==='during'));
  const ids=[...first.rows,...second.rows].map(row=>row.id).filter(id=>id.startsWith('csv-'));
  assert.equal(ids.length,205);
  assert.equal(new Set(ids).size,205);
  await rt.ref('paymentLogs/csv-sale').set({amount:3});
  await rt.ref('audit/transactions/payments/csv-sale').set({amount:0});
  const payments=(await read('payments')).rows.filter(row=>row.id==='csv-sale');
  assert.deepEqual(payments.map(row=>row.amount),[0]);
  await db.doc('bank/ledger/transactions/zz-csv-sale').set({createdAt:new Date(),type:'payment',amount:0,payerUid:'csv-person',boothUid:'reservation-system',memo:'sensitive',privateToken:'excluded'});
  t.after(async()=>{
    const cleanup=db.batch();
    for(let i=0;i<202;i++) cleanup.delete(db.doc('bank/ledger/transactions/csv-'+i));
    cleanup.delete(db.doc('bank/ledger/transactions/zz-csv-sale'));
    cleanup.delete(db.doc('users/_directory/studentIds/9792'));
    await cleanup.commit();
  });
  const batch=db.batch();
  for(let i=0;i<202;i++) batch.set(db.doc('bank/ledger/transactions/csv-'+i),{createdAt:new Date(),type:'payment',amount:100});
  await batch.commit();
  let page=await read('ledger');
  const all=[...page.rows];
  assert.ok(page.next);
  while(page.next){page=await read('ledger',page.next);all.push(...page.rows);}
  assert.equal(all.filter(r=>r.id.startsWith('csv-')).length,202);
  const sale=all.find(row=>row.id==='zz-csv-sale');
  assert.equal(sale.amount,0);
  assert.equal(sale.privateToken,undefined);
  assert.ok(sale.at>0);
  await db.doc('users/_directory/studentIds/9792').set({uid:'csv-person'});
  const params={minimal:true,studentId:'9792',boothId:'council',from:'2020-01-01'};
  let preview=await read('sales',null,undefined,params);
  const filtered=[...preview.rows];
  while(preview.next){preview=await read('sales',preview.next);filtered.push(...preview.rows);}
  assert.equal(filtered.length,1);
  assert.equal(filtered[0].amount,0);
  assert.equal(filtered[0].payerUid,undefined);
  assert.equal(filtered[0].memo,undefined);
  const id=preview.id;
  await request({step:'download',id},undefined,Math.floor(Number(id.split('-')[0])/1000));
  const audit=(await rt.ref('audit/operations/entries/'+id).get()).val();
  assert.equal(audit.status,'download_requested');
  assert.equal(audit.count,1);
  assert.ok(Object.values((await rt.ref('audit/operations/entries').get()).val()).some(r=>r.actorUid==='csv-admin1' && r.collection==='csv_ledger'));
});

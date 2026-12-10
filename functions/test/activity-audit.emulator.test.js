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
  const logs = (await db.ref('audit').get()).val();
  assert.equal(Object.keys(logs.transactions.entries).length,1);
  assert.equal(Object.keys(logs.reservations.entries).length,1);
  assert.equal(logs.reservations.history['H-0001'].type,'apply');
  assert.equal(Object.values(logs.operations.history)[0].actorUid,'admin');
  assert.equal(Object.values(logs.operations.history)[0].actorNameSnapshot,'운영 관리자');
  assert.equal(logs.reservations.history['H-0001'].occurredAtKst,'2026-01-01T09:00:00.000+09:00');
  assert.equal(logs.reservations.history['H-0001'].userName,'예약 학생');
  assert.ok(!JSON.stringify(logs).includes('sensitive-example'));

  await accounts.doc('member').set({role:'member',status:'active'});
  const request = uid => ({auth:{uid},data:{category:'transactions'}});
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

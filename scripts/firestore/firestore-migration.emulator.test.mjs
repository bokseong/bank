import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Firestore} from 'firebase-admin/firestore';

test('default 및 reservation 원본을 보존하고 재실행과 충돌을 처리한다', async t => {
  const projectId = 'demo-festival-bank';
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
  const db = new Firestore({projectId});
  const council = new Firestore({projectId, databaseId:'reservation'});
  t.after(() => Promise.all([db.terminate(), council.terminate()]));
  const run = (...args) => promisify(execFile)(process.execPath,
    ['scripts/firestore/migrate-firestore.mjs', '--project', projectId, ...args]);
  const fixtures = [
    [db,'users/sample','users/sample',{balance:1700}],
    [db,'transactions/payment','bank/ledger/transactions/payment',{amount:300}],
    [db,'festivalBooths/example/classReservations/t1','reservation/example/tickets/t1',{uid:'sample'}],
    [db,'settings/config','info/site',{systemOpen:true}],
    [council,'reservations/order/notificationTokens/device','reservation/council/tickets/order/notificationTokens/device',{enabled:true}],
  ];
  for (const [source,path,,value] of fixtures) await source.doc(path).set(value);
  const {fingerprint} = JSON.parse((await run()).stdout);
  await assert.rejects(run('--verify'), /missing destination/);
  await run('--apply',fingerprint);
  await run('--verify');
  await run('--apply',fingerprint);
  for (const [source,path,destination,value] of fixtures) {
    assert.deepEqual((await source.doc(path).get()).data(),value);
    assert.deepEqual((await db.doc(destination).get()).data(),value);
  }
  await db.doc('bank/ledger/transactions/payment').update({amount:400});
  await assert.rejects(run('--apply',fingerprint), /Destination conflict/);
  assert.equal((await db.doc('bank/ledger/transactions/payment').get()).get('amount'),400);
});

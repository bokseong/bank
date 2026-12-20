import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {findTopupRecipients, adjustUserBalance} from '../bank/index.js';

test('2·3급은 충전과 대상 조회를 할 수 없고 1급은 충전을 기록한다', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
  const db = getFirestore();
  const run = (fn, uid, data = {}) => fn.run({auth: {uid, token: {email_verified:true,}}, data});
  const group = 'manual-credit-test';
  const batch = db.batch();
  const profiles = [['a1', 'admin1'], ['a2', 'field_admin'], ['a3', 'admin3'], ['rep', 'class_rep'], ['teacher', 'teacher'],
    ['checker', 'deposit_checker'], ['shop', 'member'], ['suspended', 'member']];
  for (let i = 0; i < 24; i++) profiles.push(['student-' + i, 'member']);
  for (const [key, role] of profiles) {
    const uid = group + '-' + key;
    const id = key === 'rep' ? '7131' : uid;
    batch.set(db.doc('users/' + id), {uid, role, name: group, studentId: key === 'rep' ? id : '',
      status: key === 'suspended' ? 'suspended' : 'active', systemMerchant: key === 'shop', balance: 0});
    if (id !== uid) batch.set(db.doc('users/_directory/profileIds/' + uid), {profileId: id});
  }
  await batch.commit();
  for (const grade of ['a2', 'a3']) {
    const actor = group + '-' + grade;
    await assert.rejects(run(findTopupRecipients, actor), {code:'permission-denied'});
    await assert.rejects(run(adjustUserBalance, actor, {uid:group+'-rep', amount:10, operationId:randomUUID()}), {code:'permission-denied'});
  }
  {
    const actor = group + '-a1';
    const {users} = await run(findTopupRecipients, actor);
    const found = users.filter(u => u.name === group);
    assert.equal(found.length, 29);
    assert.ok(found.every(u => Object.keys(u).sort().join() === 'id,name,studentId'));
    const target = group + '-rep';
    assert.ok(found.some(u => u.id === target && u.studentId === '7131'));
    assert.deepEqual((await run(findTopupRecipients, actor, {term:'7131'})).users, found.filter(u => u.id === target));
    const credit = {uid: target, amount: 10, memo: '축제 현장 충전', operationId: randomUUID()};
    const {transactionId} = await run(adjustUserBalance, actor, credit);
    assert.equal((await db.doc('bank/ledger/transactions/' + transactionId).get()).get('memo'), credit.memo);
  }
  assert.equal((await db.doc('users/7131').get()).get('balance'), 10);
  await assert.rejects(run(findTopupRecipients, group + '-student-0'), {code:'permission-denied'});
});

test('same-turn credits isolate session failures, duplicate keys and invalid targets', async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), actor='burst-operator';
  const user=uid=>db.doc('users/'+uid);
  const batch=db.batch();
  batch.set(db.doc('info/site'),{systemOpen:true,festivalEnded:false,topupEnabled:true,maxTopupAmount:50000},{merge:true});
  for(const uid of [actor,'burst-a','burst-b','burst-c','burst-d']){
    batch.set(user(uid),{uid,role:uid===actor?'admin1':'member',status:'active',balance:0});
  }
  batch.set(db.doc('users/_directory/profileIds/burst-mismatch'),{profileId:'burst-a'});
  await batch.commit();
  const credit=(uid,operationId=randomUUID(),token={},amount=100)=>adjustUserBalance.run({
    auth:{uid:actor,token:{email_verified:true,...token}},data:{uid,amount,operationId,memo:'burst'}});
  const key=randomUUID();
  const result=await Promise.allSettled([
    credit('burst-a',key),credit('burst-b',randomUUID(),{passkeyLogin:'stale'}),
    credit('burst-c'),credit('burst-mismatch'),credit('burst-d',randomUUID(),{},50001),
    credit('burst-a',key),credit('burst-c')
  ]);
  assert.deepEqual(result.map(r=>r.reason?.code??'ok'),[
    'ok','permission-denied','ok','failed-precondition','failed-precondition','ok','ok'
  ]);
  assert.equal(result[0].value.transactionId,result[5].value.transactionId);
  const docs=await db.getAll(...['burst-a','burst-b','burst-c','burst-d'].map(user));
  assert.deepEqual(docs.map(s=>s.get('balance')),[100,0,200,0]);
});

test('credit reads reject stale routes and preserve idempotent retries', async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), actor='sync-operator', uid='sync-recipient';
  const route=id=>db.doc('users/_directory/profileIds/'+id);
  const profile=db.doc('users/7210');
  const op=db.doc('users/admin2-7211');
  await profile.set({uid,role:'member',balance:0,status:'active'});
  await op.set({uid:actor,role:'admin1',balance:0,status:'active'});
  const data={uid,amount:100,operationId:randomUUID(),memo:'sync'};
  const run=()=>adjustUserBalance.run({auth:{uid:actor,token:{email_verified:true}},data});
  await route(actor).set({profileId:op.id});
  await route(uid).set({profileId:op.id});
  await assert.rejects(run(),{code:'failed-precondition'});
  await route(uid).set({profileId:profile.id});
  await route(actor).set({profileId:profile.id});
  await assert.rejects(run(),{code:'failed-precondition'});
  await route(actor).set({profileId:op.id});
  const results=await Promise.all([run(),run()]);
  assert.equal(results[0].transactionId,results[1].transactionId);
  assert.equal((await profile.get()).get('balance'),100);
});

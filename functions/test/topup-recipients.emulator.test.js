import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {findTopupRecipients, adjustUserBalance, listCouncilReservers, setOfficerQrReception} from '../bank/index.js';

test('2·3급은 충전 대상 조회와 직접 지급이 거절된다', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
  const db = getFirestore();
  const run = (fn, uid, data = {}) => fn.run({auth: {uid, token: {email_verified:true,}}, data});
  const group = 'manual-credit-test';
  const batch = db.batch();
  const profiles = [['a2', 'field_admin'], ['a3', 'admin3'], ['rep', 'class_rep'], ['teacher', 'teacher'],
    ['checker', 'deposit_checker'], ['shop', 'member'], ['suspended', 'member']];
  for (let i = 0; i < 24; i++) profiles.push(['student-' + i, 'member']);
  for (const [key, role] of profiles) {
    const uid = group + '-' + key;
    const id = key === 'rep' ? '7131' : uid;
    batch.set(db.doc('users/' + id), {uid, role, name: group, studentId: key === 'rep' ? id : '',
      status: key === 'suspended' ? 'suspended' : 'active', systemMerchant: key === 'shop', balance: 0});
    if (id !== uid) batch.set(db.doc('users/_directory/profileIds/' + uid), {profileId: id});
  }
  batch.set(db.doc('reservation/council/tickets/manual-active'),{studentName:'예약자',studentIdNormalized:'7131',currentStatus:'waiting'});
  batch.set(db.doc('reservation/council/tickets/manual-done'),{studentName:'종료',currentStatus:'completed'});
  await batch.commit();
  for (const grade of ['a2', 'a3']) {
    const actor = group + '-' + grade;
    const {reservations} = await run(listCouncilReservers,actor);
    assert.deepEqual(reservations.find(x=>x.number==='manual-active'),{number:'manual-active',name:'예약자',studentId:'7131'});
    assert.equal(reservations.some(x=>x.number==='manual-done'),false);
    if (grade === 'a3') {
      assert.deepEqual(await run(setOfficerQrReception,actor,{enabled:false}),{enabled:false});
      await run(setOfficerQrReception,actor,{enabled:true});
    } else await assert.rejects(run(setOfficerQrReception,actor,{enabled:false}),{code:'permission-denied'});
    await assert.rejects(run(findTopupRecipients, actor), {code:'permission-denied'});
    await assert.rejects(run(adjustUserBalance, actor, {uid:group+'-rep', amount:10, operationId:randomUUID()}), {code:'permission-denied'});
  }
  assert.equal((await db.doc('users/7131').get()).get('balance'), 0);
  await assert.rejects(run(findTopupRecipients, group + '-student-0'), {code:'permission-denied'});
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

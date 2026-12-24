import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {staffAction, getStaffSession, updateSettings, manageBooth} from '../index.js';

test('council staff can complete the first reservation without cooking steps', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  await db.doc('reservation/council/settings/event').set({noShowGraceSeconds:60});
  const reservations = db.collection('reservation/council/tickets');
  const req={auth:{uid:'operator',token:{email_verified:true}},data:{}};
  for (const role of ['admin2','admin3','support','council']) {
    await db.doc('users/operator').set({role, name:'operator', status:'active'});
    assert.equal((await getStaffSession.run(req)).profile.role,'staff');
    await assert.rejects(updateSettings.run(req),{code:'permission-denied'});
  }
  await manageBooth.run({...req,data:{operationId:randomUUID(),action:'notice',notice:'테스트'}});
  const states = ['waiting','preparing','ready'];
  for (const [index, state] of states.entries()) {
    await reservations.doc(state).set({currentStatus:state, queueOrder:index+1, reservationNo:state});
  }
  const run = (reservationId, action, operationId = randomUUID()) =>
    staffAction.run({auth:{uid:'operator',token:{email_verified:true,}},data:{reservationId,action,operationId}});
  for (const action of ['cooking_start','cooking_complete']) {
    await assert.rejects(run('waiting',action), {code:'invalid-argument'});
  }
  await reservations.doc('later').set({currentStatus:'waiting',queueOrder:100,reservationNo:'later'});
  for (let n=4; n<=10; n++) await reservations.doc('team'+n).set({currentStatus:'waiting',queueOrder:n});
  await assert.rejects(run('later','pickup'), {code:'failed-precondition'});
  await run('team5','cancel');
  assert.equal((await reservations.doc('team5').get()).get('currentStatus'),'cancelled');
  await run('team4','hold');
  assert.equal((await reservations.doc('team4').get()).get('currentStatus'),'held');
  await run('team4','no_show');
  assert.equal((await reservations.doc('team4').get()).get('currentStatus'),'no_show');
  for (const state of states) {
    const operationId = randomUUID();
    await run(state,'pickup',operationId);
    await run(state,'pickup',operationId);
    assert.equal((await reservations.doc(state).get()).get('currentStatus'),'picked_up');
  }
});

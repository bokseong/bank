import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {staffAction} from '../index.js';

test('council staff can complete the first reservation without cooking steps', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  await getFirestore().doc('users/operator').set({role:'admin2', workBooth:'council', status:'active'});
  await db.doc('reservation/council/settings/event').set({noShowGraceSeconds:60});
  const reservations = db.collection('reservation/council/tickets');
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
  await assert.rejects(run('waiting','cancel'), {code:'permission-denied'});
  for (const state of states) {
    const operationId = randomUUID();
    await run(state,'pickup',operationId);
    await run(state,'pickup',operationId);
    assert.equal((await reservations.doc(state).get()).get('currentStatus'),'picked_up');
  }
});

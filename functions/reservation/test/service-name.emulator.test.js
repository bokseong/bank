import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {getPublicSettings} from '../index.js';

test('stored default service name is renamed once and custom names are kept', async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const ref = getFirestore().doc('reservation/council/settings/event');
  const load = async (serviceName) => {
    await ref.set({serviceName, eventName:'복성고 축제', notice:'그대로'});
    const shown = (await getPublicSettings.run({data:{}})).serviceName;
    const saved = (await ref.get()).data();
    assert.equal(saved.notice, '그대로');
    return [shown, saved.serviceName];
  };
  assert.deepEqual(await load('학생회 부스'), ['학생회 먹거리 부스','학생회 먹거리 부스']);
  assert.deepEqual(await load('겨울 간식 부스'), ['겨울 간식 부스','겨울 간식 부스']);
});

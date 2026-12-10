import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import test from 'node:test';
import {promisify} from 'node:util';
import {Firestore} from 'firebase-admin/firestore';

test('directory and archive preserve profiles, permissions data, conflicting copies and active indexes', async t => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):/);
  const projectId = 'demo-festival-directory';
  const db = new Firestore({projectId});
  t.after(() => db.terminate());
  const run = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    ['scripts/firestore/organize-firestore.mjs', '--project', projectId, ...args])).stdout);
  const canonical = 'users/_directory/studentIds/2101';
  const profile = {uid: 'a', role: 'field_admin', balance: 20, studentId: '2101'};
  const fixtures = {
    'settings/config': {open: false}, 'info/site': {open: true},
    'studentIds/2101': {uid: 'a'}, [canonical]: {uid: 'a'},
    'studentIds/2102': {uid: 'b'}, 'users/_directory/studentIds/2102': {uid: 'other'},
    'studentIds/2103/nested/one': {kept: true}, 'users/admin2-2101': profile,
    'users/_directory/profileIds/a': {profileId: 'admin2-2101'},
  };
  for (const [path, data] of Object.entries(fixtures)) await db.doc(path).create(data);
  const plan = await run();
  assert.equal(plan.changed.length, 6);
  assert.deepEqual(plan.legacy.studentIds, {matched: 1, needsReview: 1, hasChildren: 1});
  const guide = db.doc('info/internal/sections/users');
  assert.equal((await guide.get()).exists, false);
  await assert.rejects(run('--apply', '--archive-student-copies', 'stale'), /preview hash/);
  await guide.create({custom: true});
  await assert.rejects(run('--apply'), /requires review/);
  assert.equal((await db.doc('info/internal/sections/topup').get()).exists, false);
  await guide.delete();
  await run('--apply');
  assert.equal((await db.doc('studentIds/2101').get()).exists, true);
  const applied = await run('--apply', '--archive-student-copies', plan.planHash);
  assert.equal(applied.verifiedArchived, 1);
  assert.deepEqual(applied.changed, []);
  assert.equal((await db.doc('studentIds/2101').get()).exists, false);
  assert.deepEqual((await db.doc('info/internal/legacyStudentIds/2101').get()).data(), {uid: 'a'});
  for (const [path, data] of Object.entries(fixtures).filter(([path]) => path !== 'studentIds/2101'))
    assert.deepEqual((await db.doc(path).get()).data(), data);
  assert.deepEqual((await run()).changed, []);
  assert.equal((await guide.get()).get('guide.collections')['사용자 프로필·역할·현재 잔액'], 'users');
});

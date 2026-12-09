import assert from 'node:assert/strict';
import test from 'node:test';
import {getFirestore} from 'firebase-admin/firestore';
import {provisionUserProfile, requestProfileChange, updateUserAccess} from '../index.js';
import {paymentRoles, autoTopupRoles, canCreditRole} from '../bank-roles.js';

test('교사는 학번 없이 가입하고 일반회원과 같은 권한을 갖는다', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const signup = (uid, fields) => provisionUserProfile.run({auth:{uid}, data:{
    name:'동명이인', termsAccepted:true, privacyAccepted:true, ...fields
  }});
  for (const uid of ['teacher-a','teacher-b']) {
    await signup(uid, {isTeacher:true, role:'admin1'});
    const user = (await db.doc('users/'+uid).get()).data();
    assert.equal(user.role,'teacher');
    assert.equal(user.balance,0);
    assert.equal(user.studentId,'');
    assert.equal(user.isTeacher,true);
    await assert.rejects(updateUserAccess.run({auth:{uid},data:{}}), {code:'permission-denied'});
  }
  assert.equal((await db.collection('users/_directory/studentIds').get()).size,0);
  await requestProfileChange.run({auth:{uid:'teacher-a'},data:{name:'새 이름'}});
  assert.equal((await signup('teacher-a',{isTeacher:true})).state,'existing');
  await assert.rejects(signup('student-a',{}),{code:'invalid-argument'});
  await signup('student-a',{studentId:'1234'});
  await assert.rejects(signup('student-b',{studentId:'1234'}),{code:'already-exists'});
  assert.equal((await db.doc('users/student-a').get()).get('role'),'member');
  assert.ok(paymentRoles.includes('teacher') && autoTopupRoles.includes('teacher'));
  assert.ok(canCreditRole('admin3','teacher'));
  assert.equal(canCreditRole('teacher','member'),false);
});

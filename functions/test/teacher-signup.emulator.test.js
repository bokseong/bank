import assert from 'node:assert/strict';
import test from 'node:test';
import {getFirestore} from 'firebase-admin/firestore';
import {provisionUserProfile, requestProfileChange, reviewProfileChangeRequest, updateUserAccess} from '../bank/index.js';
import {paymentRoles, autoTopupRoles, canCreditRole} from '../bank/bank-roles.js';

test('교사는 학번 없이 가입하고 일반회원과 같은 권한을 갖는다', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const signup = (uid, fields) => provisionUserProfile.run({auth:{uid}, data:{
    name:'동명이인', termsAccepted:true, privacyAccepted:true, ...fields
  }});
  for (const uid of ['teacher-a','teacher-b']) {
    await signup(uid, {isTeacher:true, role:'admin1'});
    const user = (await db.doc('users/t-'+uid).get()).data();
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
  assert.equal((await db.doc('users/1234').get()).get('role'),'member');
  const operator = {auth:{uid:'role-editor',token:{}},data:{uid:'student-a',status:'active'}};
  await db.doc('users/role-editor').set({role:'admin1',status:'active'});
  await db.doc('users/1234').update({balance:123});
  let previous = '1234';
  for (const [role,id] of [['admin2','admin2-1234'],['admin3','admin3-1234'],['admin1','admin1-1234'],['member','1234']]) {
    await updateUserAccess.run({...operator,data:{...operator.data,role}});
    const profile = await db.doc('users/'+id).get();
    assert.equal(profile.get('role'),role);
    assert.equal(profile.get('uid'),'student-a');
    assert.equal(profile.get('balance'),123);
    assert.equal((await db.doc('users/'+previous).get()).exists,false);
    previous = id;
    assert.equal((await db.doc('users/_directory/profileIds/student-a').get()).get('profileId'),id);
  }
  await requestProfileChange.run({auth:{uid:'student-a'},data:{name:'수정 이름',studentId:'2345'}});
  await reviewProfileChangeRequest.run({auth:operator.auth,data:{uid:'student-a',approve:true}});
  assert.equal((await db.doc('users/2345').get()).get('balance'),123);
  assert.equal((await db.doc('users/_directory/studentIds/2345').get()).get('uid'),'student-a');
  assert.equal((await db.doc('users/_directory/studentIds/1234').get()).exists,false);
  assert.ok(paymentRoles.includes('teacher') && autoTopupRoles.includes('teacher'));
  assert.ok(canCreditRole('admin3','teacher'));
  assert.equal(canCreditRole('teacher','member'),false);
});

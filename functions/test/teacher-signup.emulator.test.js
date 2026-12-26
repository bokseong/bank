import assert from 'node:assert/strict';
import test from 'node:test';
import {getFirestore} from 'firebase-admin/firestore';
import {provisionUserProfile, requestProfileChange, reviewProfileChangeRequest, updateUserAccess} from '../bank/index.js';
import {paymentRoles, autoTopupRoles, canCreditRole} from '../bank/bank-roles.js';

test('미인증 또는 인증 정보 누락 시 가입 차단', async () => {
  for (const token of [{}, {email_verified:false}]) {
    await assert.rejects(provisionUserProfile.run({auth:{uid:'unverified',token},data:{}}),
      {code:'permission-denied',message:/이메일 인증/});
  }
});

test('교사는 학번 없이 가입하고 일반회원과 같은 권한을 갖는다', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const signup = (uid, fields) => provisionUserProfile.run({auth:{uid,token:{email_verified:true}}, data:{
    name:'동명이인', termsAccepted:true, privacyAccepted:true, ...fields
  }});
  for (const uid of ['teacher-a','teacher-b']) {
    const consentVersion = uid === 'teacher-a' ? '2026-12-26' : '2026-12-22';
    await signup(uid, {isTeacher:true, role:'admin1', consentVersion});
    const user = (await db.doc('users/t-'+uid).get()).data();
    assert.equal(user.consentVersion, consentVersion);
    assert.equal(user.role,'teacher');
    assert.equal(user.balance,0);
    assert.equal(user.studentId,'');
    assert.equal(user.isTeacher,true);
    await assert.rejects(updateUserAccess.run({auth:{uid,token:{email_verified:true}},data:{}}), {code:'permission-denied'});
  }
  assert.equal((await db.collection('users/_directory/studentIds').get()).size,0);
  await requestProfileChange.run({auth:{uid:'teacher-a',token:{email_verified:true}},data:{name:'새 이름'}});
  assert.equal((await signup('teacher-a',{isTeacher:true})).state,'existing');
  await assert.rejects(signup('student-a',{}),{code:'invalid-argument'});
  for (const studentId of ['123','10101','12a4']) {
    await assert.rejects(signup('student-a',{studentId}),{code:'invalid-argument'});
  }
  await signup('student-a',{studentId:'1234'});
  const matches = async part => (await db.collection('users').where('nameParts','array-contains',part).get()).docs.map(d=>d.id);
  for (const part of ['동','명이인','이']) assert.ok((await matches(part)).includes('1234'));
  await assert.rejects(requestProfileChange.run({auth:{uid:'student-a',token:{email_verified:true}},
    data:{name:'학생',studentId:'10101'}}),{code:'invalid-argument'});
  await assert.rejects(signup('student-b',{studentId:'1234'}),{code:'already-exists'});
  assert.equal((await db.doc('users/1234').get()).get('role'),'member');
  const operator = {auth:{uid:'role-editor',token:{email_verified:true,}},data:{uid:'student-a',status:'active'}};
  await db.doc('users/role-editor').set({role:'admin1',status:'active'});
  await db.doc('users/1234').update({balance:123});
  let previous = '1234';
  for (const [role,id] of [['support','support-1234'],['council','council-1234'],['admin1','admin1-1234'],['member','1234']]) {
    await updateUserAccess.run({...operator,data:{...operator.data,role}});
    const profile = await db.doc('users/'+id).get();
    assert.equal(profile.get('role'),role);
    assert.equal(profile.get('uid'),'student-a');
    assert.equal(profile.get('balance'),123);
    assert.equal((await db.doc('users/'+previous).get()).exists,false);
    previous = id;
    assert.equal((await db.doc('users/_directory/profileIds/student-a').get()).get('profileId'),id);
  }
  await requestProfileChange.run({auth:{uid:'student-a',token:{email_verified:true}},data:{name:'수정 이름',studentId:'2345'}});
  await reviewProfileChangeRequest.run({auth:operator.auth,data:{uid:'student-a',approve:true}});
  assert.ok((await matches('정이')).includes('2345'));
  assert.ok(!(await matches('동')).includes('2345'));
  assert.equal((await db.doc('users/2345').get()).get('balance'),123);
  assert.equal((await db.doc('users/_directory/studentIds/2345').get()).get('uid'),'student-a');
  assert.equal((await db.doc('users/_directory/studentIds/1234').get()).exists,false);
  assert.ok(paymentRoles.includes('teacher') && autoTopupRoles.includes('teacher'));
  assert.ok(canCreditRole('admin1','teacher'));
  assert.equal(canCreditRole('teacher','member'),false);
});

test('parallel signups keep one owner per number and protect legacy profiles', async t => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore();
  const signup=(uid,studentId)=>provisionUserProfile.run({
    auth:{uid,token:{email_verified:true}},
    data:{studentId,name:'학생',termsAccepted:true,privacyAccepted:true}
  });
  const ids=Array.from({length:24},(_,i)=>String(7100+i));
  const legacy=db.doc('users/old-student-test');
  t.after(async()=>{
    const cleanup=db.batch();
    cleanup.delete(legacy);
    for (const id of ids) {
      cleanup.delete(db.doc('users/'+id));
      cleanup.delete(db.doc('users/_directory/studentIds/'+id));
      for(const prefix of ['signup-a-','signup-b-'])
        cleanup.delete(db.doc('users/_directory/profileIds/'+prefix+id));
    }
    await cleanup.commit();
  });
  await legacy.set({studentId:'7199',role:'member',status:'active'});
  await assert.rejects(signup('legacy-conflict','7199'),{code:'already-exists'});
  const results=await Promise.allSettled([
    ...ids.map(id=>signup('signup-a-'+id,id)),
    signup('signup-b-'+ids[0],ids[0])
  ]);
  const rejected=results.filter(r=>r.status==='rejected');
  assert.equal(rejected.length,1);
  assert.equal(rejected[0].reason.code,'already-exists');
  const owner=(await db.doc('users/'+ids[0]).get()).get('uid');
  assert.equal((await db.doc('users/_directory/studentIds/'+ids[0]).get()).get('uid'),owner);
  assert.equal((await signup(owner,ids[0])).state,'existing');
});

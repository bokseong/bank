import {staffRole} from '../../functions/bank/bank-roles.js';
import { readProfile, routeRef, profileId, relocateProfile } from '../../functions/bank/profile-path.js';
import {readFile} from 'node:fs/promises';import {applicationDefault,initializeApp} from 'firebase-admin/app';import {getAuth} from 'firebase-admin/auth';import {FieldValue,getFirestore} from 'firebase-admin/firestore';
const file=process.argv[2];if(!file){console.error('사용법: npm run provision -- users.json');process.exit(1)}
initializeApp({credential:applicationDefault(),projectId:'hs-bokseong'});const auth=getAuth(),db=getFirestore();const rows=JSON.parse(await readFile(file,'utf8'));
for (const row of rows) {
  row.role = staffRole(row.role);
  if ((row.studentId != null && row.studentId !== '' || ['member','booth_rep'].includes(row.role)) &&
      !/^\d{4}$/.test(String(row.studentId ?? ''))) throw new Error('학번은 숫자 4자리로 입력해 주세요.');
}
await db.doc('info/site').set({festivalName:'복성페이',announcement:'안전하고 즐거운 축제가 되길 바랍니다.',systemOpen:true,paymentsEnabled:true,topupEnabled:true,autoTopupEnabled:false,topupOrderExpirySeconds:60,bankAccountLabel:'학생회 운영 계좌',bankAccountNumber:'',refundEnabled:true,minPayment:1,maxPayment:1000000,updatedAt:FieldValue.serverTimestamp()},{merge:true});
for(const row of rows){if(!['member','shop','admin1','support','council','deposit_checker'].includes(row.role)||!row.email||!row.password||!row.name)throw new Error('각 항목에 email, password, name, role(member|shop|admin1|support|council|deposit_checker)이 필요합니다.');let user;try{user=await auth.getUserByEmail(row.email)}catch(e){if(e.code!=='auth/user-not-found')throw e;user=await auth.createUser({email:row.email,password:row.password,displayName:row.name})}await db.runTransaction(async tx => {
  const old = await readProfile(db, user.uid, tx);
  const studentId = String(row.studentId || old.get('studentId') || '');
  const fields = {name:row.name, studentId, role:row.role, status:'active', updatedAt:FieldValue.serverTimestamp()};
  if (old.exists && old.get('studentId') && old.get('studentId') !== studentId)
    throw Error('기존 학번은 관리자 정보 변경 승인에서 수정하세요.');
  if (/^\d{1,10}$/.test(studentId)) {
    const registry = db.collection('users/_directory/studentIds').doc(studentId);
    const owner = await tx.get(registry);
    const others = await tx.get(db.collection('users').where('studentId','==',studentId));
    if ((owner.exists && owner.get('uid') !== user.uid) || others.docs.some(d=>(d.get('uid') || d.id) !== user.uid))
      throw Error('이미 사용 중인 학번입니다.');
    if (!owner.exists) tx.create(registry,{uid:user.uid,createdAt:FieldValue.serverTimestamp()});
  }
  if (old.exists) relocateProfile(tx, db, user.uid, old, fields);
  else {
    const id = profileId(user.uid, fields);
    tx.create(db.collection('users').doc(id), {...fields, uid:user.uid, balance:0, createdAt:FieldValue.serverTimestamp()});
    tx.set(routeRef(db, user.uid), {profileId:id});
  }
});console.log(`${row.role}: ${row.email} 준비 완료`)}

import { randomBytes, createHash } from 'node:crypto';
import { generateRegistrationOptions, generateAuthenticationOptions,
  verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { getAuth } from 'firebase-admin/auth';
import { getApp } from 'firebase-admin/app';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { readProfile } from './profile-path.js';
import { accountSuspendedError, checkSession } from './operator-auth.js';
import { normalizeRole } from './bank-roles.js';

const rpID = 'bokseong.github.io';
// Public SHA-256 certificate hash of the release APK. Never accept a debug signer.
const origins = () => ['https://'+rpID,'android:apk-key-hash:rrJ_aSTVgx0qQVRhho87MU3SvY9GpIf5f-iLkQ7BvSg'];
export const randomId = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const failure = message => new HttpsError('failed-precondition',message);
const warning = '유출된 비밀번호가 확인되어 패스키를 차단했습니다. 비밀번호를 변경한 뒤 다시 로그인하여 패스키를 새로 등록하세요.';
const generic = '사용할 수 있는 패스키가 없습니다. 기존 계정으로 로그인하세요.';
export function checkAccount(user) {
  if (!user || user.status !== 'active' || user.withdrawalId || user.systemMerchant ||
      !['member','teacher','admin1','support','council','booth_rep','deposit_checker'].includes(normalizeRole(user.role)))
    throw failure('기존 방식으로 로그인하고 회원가입을 완료하세요.');
}
export function recent(auth,profile,returning=false) {
  const when=auth.token?.auth_time*1000;
  if (!Number.isSafeInteger(when) || (returning && when <= (profile.createdAt?.toMillis?.() || 0)) || Date.now()-when>600000)
    throw failure('보안 설정을 변경하려면 가입을 완료한 뒤 다시 로그인하세요. 로그인 후 10분 안에 설정할 수 있습니다.');
}

async function passwordTime(uid) {
  const project=process.env.GCLOUD_PROJECT;
  if (!project || project.startsWith('demo-') || process.env.FIREBASE_AUTH_EMULATOR_HOST)
    throw failure('인증 계정 변경 이력을 확인할 수 없습니다.');
  const token=await getApp().options.credential.getAccessToken();
  const response=await fetch('https://identitytoolkit.googleapis.com/v1/projects/'+project+'/accounts:lookup',{
    method:'POST',headers:{Authorization:'Bearer '+token.access_token,'Content-Type':'application/json'},
    body:JSON.stringify({localId:[uid]}),signal:AbortSignal.timeout(5000),redirect:'error'
  });
  if (!response.ok) throw failure('비밀번호 변경 시각을 확인할 수 없습니다.');
  const user=(await response.json()).users?.[0];
  if (user?.localId!==uid || !Number(user.passwordUpdatedAt)) throw failure(warning);
  return Number(user.passwordUpdatedAt);
}

// Only a freshly authenticated password session may report its own local
// Password Defense result. Never accept a target email, UID or plaintext password.
export async function lockExposed(db,auth) {
  if (!auth?.uid || auth.token?.firebase?.sign_in_provider!=='password' ||
      !(auth.token.auth_time*1000 > Date.now()-120000))
    throw new HttpsError('permission-denied','현재 비밀번호 인증이 필요합니다.');
  return db.runTransaction(async tx=>{
    const user=await readProfile(db,auth.uid,tx);
    if (!user.exists || user.get('passkeyLockedAt')) return {locked:true};
    tx.update(user.ref,{passkeyLockedAt:FieldValue.serverTimestamp()});
    return {locked:true};
  });
}

async function registrationAccount(db,auth,checkPasswordTime) {
  if (!auth) throw new HttpsError('unauthenticated','로그인하세요.');
  const snapshot=await readProfile(db,auth.uid);
  const profile=snapshot.data();
  checkAccount(profile);
  recent(auth,profile,true);
  checkSession(profile,auth);
  if (profile.passkeyLockedAt) {
    const changed=await checkPasswordTime(auth.uid);
    if (!(changed>profile.passkeyLockedAt.toMillis() && (auth.token.auth_time+1)*1000>changed) ||
        auth.token.firebase?.sign_in_provider==='custom') throw failure(warning);
  }
  return profile;
}

const lifetime = () => Timestamp.fromMillis(Date.now()+120000);
const valid = (challenge,purpose) => challenge?.purpose===purpose && challenge.until?.toMillis()>Date.now();
export async function startKey(db,auth,purpose,binding={},checkPasswordTime=passwordTime) {
  let options,uid=null,handle=null,previous=null,lockedAt=null;
  if (purpose==='register') {
    const user=await registrationAccount(db,auth,checkPasswordTime);
    if (user.passkeyId && !user.passkeyLockedAt) throw failure('기존 패스키를 먼저 해제하세요.');
    uid=auth.uid;
    previous=user.passkeyId || null;
    lockedAt=user.passkeyLockedAt?.toMillis() ?? null;
    const bytes=randomBytes(32);
    handle=bytes.toString('base64url');
    options=await generateRegistrationOptions({rpID,rpName:'복성페이',userID:bytes,
      userName:auth.token.email || '복성페이 회원',attestationType:'none',timeout:90000,
      authenticatorSelection:{residentKey:'required',userVerification:'required'}});
  } else {
    let allowCredentials;
    if (purpose!=='login') {
      uid=auth.uid;
      const credential=(await db.collection('passkeys').doc(binding.keyId).get()).data();
      if (!credential || credential.uid!==uid) throw failure(generic);
      allowCredentials=[{id:credential.id}];
    }
    options=await generateAuthenticationOptions({rpID,userVerification:'required',allowCredentials,timeout:90000});
  }
  const ref=db.collection('securityRequests').doc(randomId());
  await ref.create({purpose,uid,challenge:options.challenge,handle,previous,lockedAt,binding,until:lifetime()});
  return {requestId:ref.id,options};
}

async function challengeFor(db,data,purpose) {
  if (!/^[a-f0-9]{64}$/.test(data.requestId||'') || !/^[a-zA-Z0-9_-]{1,1400}$/.test(data.response?.id||''))
    throw failure('패스키 요청을 다시 시작하세요.');
  const ref=db.collection('securityRequests').doc(data.requestId);
  const pending=(await ref.get()).data();
  if (!valid(pending,purpose)) throw failure('패스키 요청이 만료되었습니다.');
  return {ref,pending,key:db.collection('passkeys').doc(hash(data.response.id))};
}

export async function registerKey(db,auth,data,checkPasswordTime=passwordTime) {
  const {ref,pending,key}=await challengeFor(db,data,'register');
  if (!auth || pending.uid!==auth.uid) throw failure(generic);
  await registrationAccount(db,auth,checkPasswordTime);
  const result=await verifyRegistrationResponse({response:data.response,expectedChallenge:pending.challenge,
    expectedOrigin:origins(),expectedRPID:rpID,requireUserVerification:true}).catch(()=>null);
  const credential=result?.registrationInfo?.credential;
  if (!result?.verified || !credential || credential.id!==data.response.id) throw failure('패스키를 등록할 수 없습니다.');
  return db.runTransaction(async tx=>{
    const user=await readProfile(db,auth.uid,tx);
    checkAccount(user.data());
    checkSession(user.data(),auth);
    if (!valid((await tx.get(ref)).data(),'register') || (user.get('passkeyId')||null)!==pending.previous ||
        (user.get('passkeyLockedAt')?.toMillis()??null)!==pending.lockedAt) throw failure('등록을 다시 시작하세요.');
    tx.create(key,{id:credential.id,uid:auth.uid,handle:pending.handle,publicKey:Buffer.from(credential.publicKey),
      counter:credential.counter,createdAt:FieldValue.serverTimestamp()});
    if (pending.previous) tx.delete(db.collection('passkeys').doc(pending.previous));
    tx.update(user.ref,{passkeyId:key.id,passkeyLockedAt:FieldValue.delete()});
    tx.delete(ref);
    return {registered:true};
  });
}

export async function verifyKey(db,auth,data,purpose,issue=async(uid,claims)=>getAuth().createCustomToken(uid,claims)) {
  const {ref,pending,key}=await challengeFor(db,data,purpose);
  const record=(await key.get()).data();
  if (!record || (purpose!=='login' && (pending.uid!==auth?.uid || record.uid!==auth?.uid)) ||
      (purpose==='login' && data.response.response?.userHandle!==record.handle)) throw failure(generic);
  const result=await verifyAuthenticationResponse({response:data.response,expectedChallenge:pending.challenge,
    expectedOrigin:origins(),expectedRPID:rpID,requireUserVerification:true,
    credential:{id:record.id,publicKey:new Uint8Array(record.publicKey),counter:record.counter}}).catch(()=>null);
  if (!result?.verified) throw failure('패스키 확인에 실패했습니다. 다시 시도하세요.');
  const profile=await db.runTransaction(async tx=>{
    const [current,req]=await tx.getAll(key,ref);
    const snap=await readProfile(db,record.uid,tx);
    const user=snap.data();
    if (!valid(req.data(),purpose) || current.get('counter')!==record.counter || user?.passkeyId!==key.id ||
        current.get('uid')!==record.uid || current.get('handle')!==record.handle) throw failure(generic);
    if (purpose==='login' && user.status==='suspended') throw accountSuspendedError();
    checkAccount(user);
    if (user.passkeyLockedAt) throw failure(warning);
    tx.update(key,{counter:result.authenticationInfo.newCounter});
    tx.delete(ref);
    return user;
  });
  if (purpose!=='login') return {...pending.binding,keyId:key.id};
  const account=await getAuth().getUser(record.uid);
  if (account.disabled) throw accountSuspendedError();
  if (!account.emailVerified) throw failure('이메일 인증이 필요합니다. 기존 로그인 방식으로 접속해 인증해 주세요.');
  return {token:await issue(record.uid,{passkeyLogin:key.id,passkeyRole:profile.role})};
}

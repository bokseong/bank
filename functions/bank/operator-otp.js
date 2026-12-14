import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { activeOperator, sessionRef, verified, passkeySession } from './operator-auth.js';
import { normalizeRole } from './bank-roles.js';
import { readProfile } from './profile-path.js';

const id = () => randomBytes(16).toString('hex');
const minute = 60000;
const error = (message,code='permission-denied') => new HttpsError(code,message);
export function seal(key,uid,secret) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from(uid));
  const data = Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),data]).toString('base64');
}
export function open(key,uid,sealed) {
  const data = Buffer.from(sealed,'base64');
  const decipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  decipher.setAAD(Buffer.from(uid));
  decipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
}

// A stable, server-only encryption key is required for the enrolled TOTP seeds.
// Email verification uses Firebase Auth. Never send text messages or log codes.
export async function operatorAction(db,request,readKey) {
  const {auth,data} = request;
  if (!auth?.uid) throw error('로그인하세요.','unauthenticated');
  const {uid,token} = auth;
  const action = data?.action;
  const settings = db.doc('info/site');
  const factorRef = db.collection('operatorFactors').doc(uid);
  const result = await db.runTransaction(async tx=>{
    const profile = (await readProfile(db,uid,tx)).data();
    if (!activeOperator(profile)) throw error('활성 관리자와 입금 확인 담당자만 이용할 수 있습니다.');
    const admin = normalizeRole(profile.role) === 'admin1';
    const policy = (await tx.get(settings)).get('operatorAuth') || {enabled:false,version:'initial'};
    if (action === 'status' && !policy.enabled && !data.setup) return {required:false};
    if (!policy.enabled && !admin) throw error('1급 관리자만 추가 인증을 설정할 수 있습니다.');
    const session = sessionRef(db,auth);
    const now = Date.now();
    const [factorDoc, proofDoc] = await tx.getAll(factorRef,session);
    const factor = factorDoc.data() || {};
    const proof = proofDoc.data();
    const confirmed = verified(proof,policy,profile,auth) || passkeySession(profile,auth);
    const emailOK = token.email_verified === true && !!token.email;
    if (action === 'status') return {
      required: !confirmed, registered: !!factor.secret, verifyEmail: !emailOK,
      enabled:policy.enabled, version:policy.version
    };
    if (!emailOK && !(action==='policy' && confirmed)) throw error('먼저 계정의 이메일 주소를 확인하세요.');
    if (action === 'policy') {
      if (!admin || !confirmed || typeof data.enabled !== 'boolean' ||
          data.enabled === policy.enabled || data.version !== policy.version)
        throw error('1급 관리자 인증 또는 설정 상태를 다시 확인하세요.');
      const next = {enabled:data.enabled,version:id()};
      tx.set(settings,{operatorAuth:next,updatedAt:FieldValue.serverTimestamp(),updatedBy:uid},{merge:true});
      // Keep only the administrator who confirmed this change signed in.
      tx.update(session,{version:next.version});
      return next;
    }
    if (action !== 'begin' && action !== 'verify') throw error('잘못된 인증 요청입니다.','invalid-argument');
    const key = Buffer.from(readKey(),'base64');
    if (key.length !== 32) throw error('운영 인증 키 설정이 필요합니다.','failed-precondition');
    if (action === 'begin') {
      if (factor.secret) throw error('이미 등록된 인증 앱이 있습니다.');
      if (token.auth_time * 1000 < now - 10 * minute || !Number.isInteger(token.auth_time))
        throw error('인증 앱을 등록하려면 다시 로그인하세요.');
      const secret = new Secret({size:20}).base32;
      tx.set(factorRef,{pending:{sealed:seal(key,uid,secret),session:session.id,version:policy.version,
        email:token.email,until:Timestamp.fromMillis(now+5*minute)}},{merge:true});
      return {secret};
    }
    if (typeof data.code !== 'string' || !/^[0-9]{6}$/.test(data.code))
      throw error('6자리 코드를 입력하세요.','invalid-argument');
    const pending = factor.pending;
    if (!factor.secret && (!pending || pending.session !== session.id ||
        pending.version !== policy.version || pending.email !== token.email || pending.until.toMillis() <= now))
      throw error('등록 시간이 만료되었습니다. 등록을 다시 시작하세요.','failed-precondition');
    const recent = factor.windowStart > now-5*minute;
    const failures = recent ? factor.failures : 0;
    if (failures >= 5) throw error('인증 시도가 많습니다. 5분 후 다시 시도하세요.','resource-exhausted');
    const sealed = factor.secret || pending.sealed;
    const otp = new TOTP({secret:open(key,uid,sealed),digits:6,period:30,algorithm:'SHA1'});
    const delta = otp.validate({token:data.code,timestamp:now,window:1});
    const counter = Math.floor(now / 30000) + delta;
    if (delta === null || counter <= (factor.counter ?? -1)) {
      // Return first, then reject outside the transaction so failed attempts persist.
      tx.set(factorRef,{failures:failures+1,windowStart:recent?factor.windowStart:now},{merge:true});
      return {invalid:true};
    }
    tx.set(factorRef,{secret:sealed,counter,failures:0,windowStart:now});
    tx.set(session,{uid,role:profile.role,email:token.email,version:policy.version,
      confirmedAt:FieldValue.serverTimestamp(),until:Timestamp.fromMillis(now+24*60*minute)});
    return {verified:true,version:policy.version};
  });
  if (result.invalid) throw error('새로운 6자리 코드를 확인해 주세요.','invalid-argument');
  return result;
}

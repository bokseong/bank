import { scrypt, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
import { Secret, TOTP } from 'otpauth';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { readProfile } from './profile-path.js';
import { requireOperatorProof } from './operator-auth.js';
import { seal, open } from './operator-otp.js';
import { checkAccount, recent, randomId, startKey, verifyKey } from './passkeys.js';

const derive = promisify(scrypt);
const fail = msg => new HttpsError('failed-precondition',msg);
const methodOf = p => p.paymentSecurity?.method || 'none';
const versionOf = p => p.paymentSecurity?.version || 'initial';
const keyOf = p => {
  if (!p.passkeyId || p.passkeyLockedAt) throw fail('비밀번호 변경이 필요하면 변경한 후 설정에서 패스키를 등록하세요.');
  return p.passkeyId;
};
const until = ms => Timestamp.fromMillis(Date.now()+ms);
const six = code => typeof code==='string' && /^[0-9]{6}$/.test(code);
const pinHash = (key,uid,code,salt) => derive(createHmac('sha256',key).update('pin:'+uid+':'+code).digest(),salt,32);
const factorUid = uid => 'payment:'+uid;

export function grantRef(db,id) {
  if (typeof id==='string' && /^[0-9a-f]{64}$/.test(id)) return db.collection('paymentApprovals').doc(id);
  return null;
}
export function requireApproval(tx,doc,profile,uid,target,amount) {
  const method=methodOf(profile);
  if (method==='none') return;
  const g=doc?.data();
  if (!g || g.uid!==uid || g.method!==method || g.version!==versionOf(profile) ||
      g.target!==target || g.amount!==amount || !(g.until?.toMillis()>Date.now()) ||
      (method==='passkey' && g.keyId!==keyOf(profile)))
    throw new HttpsError('permission-denied','설정한 결제 인증을 다시 진행하세요.');
  tx.delete(doc.ref);
}

function binding(data,profile) {
  if (data.target==='change') return {target:'change',amount:0,version:versionOf(profile)};
  if (!/^bank\/checkout\/(orders|reservationCheckouts)\/[a-zA-Z0-9_-]{8,256}$/.test(data.target||'') ||
      !Number.isSafeInteger(data.amount) || data.amount<0) throw fail('주문과 금액을 다시 확인하세요.');
  return {target:data.target,amount:data.amount,version:versionOf(profile)};
}

export async function paymentSecurity(db,auth,data,key) {
  const uid=auth.uid, action=data?.action;
  const ref=db.collection('paymentSecrets').doc(uid);
  const pending=db.collection('paymentEnrollments').doc(uid);
  const session=auth.token.auth_time;
  if (key.length!==32) throw fail('결제 보안 설정을 확인하세요.');
  const first=(await readProfile(db,uid)).data();
  checkAccount(first);
  await requireOperatorProof(db,first,auth);
  if (action==='startPaymentKey') {
    if (methodOf(first)!=='passkey') throw fail('결제 설정이 변경되었습니다.');
    return startKey(db,auth,'payment',{...binding(data,first),keyId:keyOf(first)});
  }
  const signed=action==='confirmPaymentKey' ? await verifyKey(db,auth,data,'payment') : null;
  const result=await db.runTransaction(async tx=>{
    const user=await readProfile(db,uid,tx), profile=user.data();
    checkAccount(profile);
    await requireOperatorProof(db,profile,auth,tx);
    const [factorDoc,enrollment]=await tx.getAll(ref,pending);
    const factor=factorDoc.data() || {}, now=Date.now();
    const method=methodOf(profile);
    if (action==='removeKey') {
      recent(auth,profile);
      if (method==='passkey') throw fail('먼저 결제 인증 방식을 변경하세요.');
      if (!profile.passkeyId || profile.passkeyLockedAt) throw fail('기존 패스키를 해제할 수 없습니다.');
      tx.delete(db.collection('passkeys').doc(profile.passkeyId));
      tx.update(user.ref,{passkeyId:FieldValue.delete()});
      return {removed:true};
    }
    if (action==='beginPaymentOtp') {
      recent(auth,profile);
      const secret=new Secret({size:20}).base32;
      tx.set(pending,{session,sealed:seal(key,factorUid(uid),secret),until:until(300000)});
      return {secret};
    }
    const recentFailures=factor.windowStart>now-300000;
    const failures=recentFailures ? factor.failures || 0 : 0;
    const failed=()=>{
      tx.set(ref,{failures:failures+1,windowStart:recentFailures?factor.windowStart:now},{merge:true});
      return {invalid:true};
    };
    if (failures>=5) throw new HttpsError('resource-exhausted','인증 시도가 많습니다. 5분 후 다시 시도하세요.');
    if (action==='savePayment') {
      if (!['none','pin','otp','passkey'].includes(data.method)) throw fail('결제 인증 방식을 확인하세요.');
      if (method==='none') recent(auth,profile);
      const approval=grantRef(db,data.approval);
      const previous=approval ? await tx.get(approval) : null;
      let next={};
      if (data.method==='pin') {
        if (!six(data.newCode)) throw fail('결제 PIN은 숫자 6자리입니다.');
        const salt=randomBytes(16);
        next={salt,hash:await pinHash(key,uid,data.newCode,salt)};
      } else if (data.method==='otp') {
        const setup=enrollment.data();
        if (!setup || setup.session!==session || setup.until.toMillis()<=now) throw fail('결제용 인증 앱을 다시 등록하세요.');
        const generator=new TOTP({secret:open(key,factorUid(uid),setup.sealed)});
        const delta=six(data.newCode) ? generator.validate({token:data.newCode,timestamp:now,window:1}) : null;
        if (delta===null) return failed();
        next={secret:setup.sealed,counter:Math.floor(now/30000)+delta};
      } else if (data.method==='passkey') keyOf(profile);
      requireApproval(tx,previous,profile,uid,'change',0);
      tx.set(ref,next);
      tx.delete(pending);
      tx.update(user.ref,{paymentSecurity:{method:data.method,version:randomId()}});
      return {saved:true};
    }
    if (!['approvePayment','confirmPaymentKey'].includes(action)) throw fail('잘못된 요청입니다.');
    const detail=binding(data,profile);
    let update={failures:0};
    if (method==='passkey') {
      if (!signed || signed.keyId!==keyOf(profile) || signed.version!==detail.version ||
          signed.amount!==detail.amount || signed.target!==detail.target) throw fail('해당 주문의 패스키 확인이 필요합니다.');
    } else if (method==='pin') {
      if (!six(data.code) || !factor.hash ||
          !timingSafeEqual(factor.hash,await pinHash(key,uid,data.code,factor.salt))) return failed();
    } else if (method==='otp') {
      if (!six(data.code) || !factor.secret) return failed();
      const generator=new TOTP({secret:open(key,factorUid(uid),factor.secret)});
      const delta=generator.validate({token:data.code,timestamp:now,window:1});
      const counter=Math.floor(now/30000)+delta;
      if (delta===null || counter<=factor.counter) return failed();
      update.counter=counter;
    } else throw fail('결제 설정을 다시 확인하세요.');
    const grant=db.collection('paymentApprovals').doc(randomId());
    tx.create(grant,{...detail,uid,method,keyId:signed?.keyId || null,until:until(90000)});
    tx.set(ref,update,{merge:true});
    return {approval:grant.id};
  });
  if (result.invalid) throw new HttpsError('invalid-argument','PIN 또는 인증 앱의 최신 6자리 코드를 확인하세요.');
  return result;
}

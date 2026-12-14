import { HttpsError } from 'firebase-functions/v2/https';
import { normalizeRole } from './bank-roles.js';

const privileged = new Set(['admin1','admin2','admin3','deposit_checker']);
export const isOperator = profile => privileged.has(normalizeRole(profile?.role));
export const activeOperator = profile => isOperator(profile) && profile.status === 'active' &&
  !profile.systemMerchant && !profile.withdrawalId;

export function checkLoginStatus(profile) {
  // A new account has no profile yet.
  if (profile && (profile.status === 'suspended' || profile.withdrawalId || profile.systemMerchant))
    throw new HttpsError('permission-denied','현재 로그인할 수 없는 계정입니다. 운영 본부에 문의하세요.');
}

export function sessionRef(db,auth) {
  const id = auth.token?.operatorSession;
  if (!/^[a-f0-9]{32}$/.test(id || ''))
    throw new HttpsError('permission-denied','로그아웃한 뒤 다시 로그인하여 추가 인증을 진행하세요.');
  return db.collection('operatorSessions').doc(id);
}

export function verified(proof,policy,profile,auth) {
  return auth.token?.email_verified === true && !!policy?.version && proof?.version === policy.version &&
    proof.uid === auth.uid && proof.role === profile.role && proof.email === auth.token?.email &&
    proof.until?.toMillis() > Date.now();
}

export function passkeySession(profile,auth) {
  const token=auth?.token;
  return !!token?.passkeyLogin && token.firebase?.sign_in_provider==='custom' &&
    !profile?.passkeyLockedAt && profile?.passkeyId===token.passkeyLogin && token.passkeyRole===profile.role;
}

export async function requireOperatorProof(db,profile,auth,tx) {
  if (auth?.token?.passkeyLogin && !passkeySession(profile,auth))
    throw new HttpsError('permission-denied','패스키를 사용할 수 없습니다. 비밀번호 변경 뒤 다시 로그인하세요.');
  if (!isOperator(profile)) return;
  const deny = () => { throw new HttpsError('permission-denied','복성페이 홈에서 운영 계정 추가 인증을 완료하세요.'); };
  if (!activeOperator(profile)) deny();
  if (passkeySession(profile,auth)) return;
  const read = ref => tx ? tx.get(ref) : ref.get();
  const policy = (await read(db.doc('info/site'))).get('operatorAuth');
  if (!policy?.enabled) return;
  const proof = (await read(sessionRef(db,auth))).data();
  if (!verified(proof,policy,profile,auth)) deny();
}

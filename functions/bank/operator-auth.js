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

export function passkeySession(profile,auth) {
  const token=auth?.token;
  return !!token?.passkeyLogin && token.firebase?.sign_in_provider==='custom' &&
    !profile?.passkeyLockedAt && profile?.passkeyId===token.passkeyLogin && token.passkeyRole===profile.role;
}

export function checkSession(profile,auth) {
  if (auth?.token?.passkeyLogin && !passkeySession(profile,auth))
    throw new HttpsError('permission-denied','패스키를 사용할 수 없습니다. 비밀번호 변경 뒤 다시 로그인하세요.');
  if (isOperator(profile) && !activeOperator(profile))
    throw new HttpsError('permission-denied','활성 운영 계정이 필요합니다.');
}

import { HttpsError } from 'firebase-functions/v2/https';
import { normalizeRole, staffRole } from './bank-roles.js';

const privileged = new Set(['admin1','support','council','deposit_checker']);
export const isOperator = profile => privileged.has(normalizeRole(profile?.role));
export const activeOperator = profile => isOperator(profile) && profile.status === 'active' &&
  !profile.systemMerchant && !profile.withdrawalId;

export function accountSuspendedError() {
  return new HttpsError('permission-denied', '[ACCOUNT_SUSPENDED] 이용이 정지된 계정입니다.', {reason: 'account_suspended'});
}

export function checkLoginStatus(profile) {
  // A new account has no profile yet.
  if (profile?.status === 'suspended') throw accountSuspendedError();
  if (profile?.withdrawalId || profile?.systemMerchant)
    throw new HttpsError('permission-denied','현재 로그인할 수 없는 계정입니다. 운영 본부에 문의하세요.');
}

export function passkeySession(profile,auth) {
  const token=auth?.token;
  return !!token?.passkeyLogin && token.firebase?.sign_in_provider==='custom' &&
    !profile?.passkeyLockedAt && profile?.passkeyId===token.passkeyLogin && staffRole(token.passkeyRole)===staffRole(profile.role);
}

export function checkSession(profile,auth) {
  if (auth?.token?.passkeyLogin && !passkeySession(profile,auth))
    throw new HttpsError('permission-denied','패스키를 사용할 수 없습니다. 비밀번호 변경 뒤 다시 로그인하세요.',{reason:'passkey_session_invalid'});
  if (isOperator(profile) && !activeOperator(profile))
    throw new HttpsError('permission-denied','활성 운영 계정이 필요합니다.',{reason:'account_ineligible'});
}

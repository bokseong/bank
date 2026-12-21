import { describe, expect, it } from 'vitest';
import { isAccountSuspended } from '../../public/account-suspension.js';

describe('account suspension routing', () => {
  it.each([
    {code:'auth/user-disabled'},
    {code:'auth/blocking-function-error-response-[account-suspended]'},
    {code:'functions/permission-denied', details:{reason:'account_suspended'}},
    {code:'auth/internal-error', message:'Firebase: [ACCOUNT_SUSPENDED] 이용이 정지된 계정입니다.'}
  ])('recognizes a confirmed suspension', error => expect(isAccountSuspended(error)).toBe(true));

  it.each([
    {code:'auth/invalid-credential'}, {code:'auth/popup-closed-by-user'},
    {code:'permission-denied'}, {code:'auth/internal-error'}, {code:'auth/error-code:-47'},
    {code:'functions/failed-precondition', message:'유출된 비밀번호가 확인되어 패스키를 차단했습니다.'}
  ])('keeps other errors on the current screen', error => expect(isAccountSuspended(error)).toBe(false));
});

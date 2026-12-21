// Auth blocking functions can wrap the server message in an SDK error.
export function isAccountSuspended(error) {
  return error?.code === 'auth/user-disabled' ||
    error?.details?.reason === 'account_suspended' ||
    /\[account[_-]suspended\]/i.test(error?.message ?? '') ||
    /\[account-suspended\]/i.test(error?.code ?? '');
}

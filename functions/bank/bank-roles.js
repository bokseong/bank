const aliases = new Map([['class_rep', 'booth_rep'], ['student', 'member'], ['booth', 'shop'], ['admin', 'admin1'], ['admin2', 'admin3']]);

export function normalizeRole(role) {
  return aliases.get(role) ?? role;
}

export const paymentRoles = Object.freeze(['member', 'teacher', 'booth_rep', 'admin1', 'field_admin', 'admin3']);
export const autoTopupRoles = Object.freeze(['member', 'teacher', 'booth_rep']);
export const creditOperatorRoles = Object.freeze(['admin1', 'field_admin', 'admin3']);

export function canCreditRole(actor, recipient) {
  const operator = normalizeRole(actor);
  const target = normalizeRole(recipient);
  return creditOperatorRoles.includes(operator) &&
    (['member', 'teacher', 'booth_rep'].includes(target) ||
     (operator === 'admin1' && creditOperatorRoles.includes(target)));
}

export const ROOT_ADMIN_EMAIL = "github.jwastro09@gmail.com";

export function isProtectedAccount(actorUid, targetUid, target) {
  return target.systemMerchant === true || actorUid === targetUid || target.studentId === 'ADMIN' ||
    String(target.email || '').toLowerCase() === ROOT_ADMIN_EMAIL;
}

export function hasBoothSession(user, auth) {
  const authTime = auth.token.auth_time;
  return Number.isInteger(authTime) && user.boothSession?.authTime === authTime;
}

export function boothStaffScope(user, auth, booth, boothId) {
  if (user.status !== 'active') return null;
  const role = normalizeRole(user.role);
  if (role === 'admin1') return 'admin';
  if (role === 'field_admin' && user.workBooth === boothId) return 'worker';
  if (role === 'booth_rep' && hasBoothSession(user, auth) &&
      user.boothSession.boothId === boothId && booth?.managerUids?.includes(auth.uid)) return 'manager';
  return null;
}

export function passedBoothChallenge(challenge, boothId, authTime, now) {
  return challenge?.boothId === boothId && Number.isInteger(authTime) &&
    authTime > challenge.previous && authTime >= Math.ceil(challenge.since / 1000) &&
    now >= challenge.since && now - challenge.since <= 300000;
}

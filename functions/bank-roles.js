const aliases = new Map([['student', 'member'], ['booth', 'shop'], ['admin', 'admin1']]);

export function normalizeRole(role) {
  return aliases.get(role) ?? role;
}

export const paymentRoles = Object.freeze(['member', 'class_rep', 'admin1', 'admin2']);
export const autoTopupRoles = Object.freeze(['member', 'class_rep']);
export const creditOperatorRoles = Object.freeze(['admin1', 'admin2']);

export function canCreditRole(actor, recipient) {
  const operator = normalizeRole(actor);
  const target = normalizeRole(recipient);
  return creditOperatorRoles.includes(operator) &&
    (['member', 'class_rep', 'shop'].includes(target) ||
     (operator === 'admin1' && creditOperatorRoles.includes(target)));
}

export const ROOT_ADMIN_EMAIL = "github.jwastro09@gmail.com";

export function isProtectedAccount(actorUid, targetUid, target) {
  return actorUid === targetUid || target.studentId === 'ADMIN' ||
    String(target.email || '').toLowerCase() === ROOT_ADMIN_EMAIL;
}

const staffAliases = new Map([['admin2','support'],['admin3','council'],['field_admin','support']]);
export const staffRole = role => staffAliases.get(role) ?? role;
const aliases = new Map([['class_rep', 'booth_rep'], ['student', 'member'], ['booth', 'shop'], ['admin', 'admin1'], ...staffAliases]);

export function normalizeRole(role) {
  return aliases.get(role) ?? role;
}

export const paymentRoles = Object.freeze(['member', 'teacher', 'booth_rep', 'admin1', 'support', 'council']);
export const councilStaffRoles = Object.freeze(['support','council']);
export const autoTopupRoles = Object.freeze(['member', 'teacher', 'booth_rep', ...councilStaffRoles]);
export const adminRoles = Object.freeze(['admin1', 'support', 'council']);
export const bingoOperatorRoles = Object.freeze(['admin1', 'council']);
export const collectorRoles = Object.freeze(['admin1', 'admin', 'deposit_checker']);
export const creditOperatorRoles = Object.freeze(['admin1']);
export const donationOperatorRoles = Object.freeze(['admin1', ...councilStaffRoles]);
export const councilCatalogBooths = Object.freeze(['council-photo','council-keyring']);

export function canCreditRole(actor, recipient) {
  const operator = normalizeRole(actor);
  const target = normalizeRole(recipient);
  return creditOperatorRoles.includes(operator) &&
    (['member', 'teacher', 'booth_rep'].includes(target) ||
     adminRoles.includes(target));
}

export const ROOT_ADMIN_EMAIL = "github.jwastro09@gmail.com";

// Pin the single verified account even after an email or student number change.
// The client uses this only to hide controls. The server checks the Auth UID.
export async function isRootUid(uid) {
  if (!uid || typeof uid !== 'string') return false;
  const data = new TextEncoder().encode('festival-root-v1:' + uid);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') ===
    'bf114ce961dbe5b8d2a53eb8ae7de2a2c8a2ba75c8aa834b612eab93f6ef7f63';
}

export function isProtectedAccount(actorUid, targetUid, target) {
  return target.rootProtected === true || target.systemMerchant === true || actorUid === targetUid || target.studentId === 'ADMIN' ||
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
  if (boothId === 'council-donate') return null;
  if (councilStaffRoles.includes(role) && councilCatalogBooths.includes(boothId)) return 'manager';
  if (councilStaffRoles.includes(role) && boothId === 'council') return 'worker';
  if (role === 'booth_rep' && hasBoothSession(user, auth) &&
      user.boothSession.boothId === boothId && booth?.managerUids?.includes(auth.uid)) return 'manager';
  return null;
}

export function passedBoothChallenge(challenge, boothId, authTime, now) {
  return challenge?.boothId === boothId && Number.isInteger(authTime) &&
    authTime > challenge.previous && authTime >= Math.ceil(challenge.since / 1000) &&
    now >= challenge.since && now - challenge.since <= 300000;
}

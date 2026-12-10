import {readProfile} from './profile-path.js';

export function auditTimeKst(at) {
  return new Date(at + 9 * 60 * 60 * 1000).toISOString().replace(/Z$/, '+09:00');
}

export function auditUid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\s/:]/.test(value) ? value : null;
}

export async function auditName(db, uid, snapshotName) {
  if (typeof snapshotName === 'string' && snapshotName.trim()) return snapshotName.trim().slice(0, 80);
  if (!auditUid(uid)) return null;
  const profile = await readProfile(db, uid);
  const name = profile.get('name');
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : null;
}

export async function withAuditDetails(db, value) {
  const actorUid = auditUid(value.actorUid ?? value.checkerUid ?? value.respondedBy ?? value.by ?? value.uid);
  const userUid = auditUid(value.userUid ?? value.payerUid ?? value.customerUid ?? value.uid);
  const [actorName, userName] = await Promise.all([
    auditName(db, actorUid, value.actorName || (actorUid && actorUid === userUid ? value.userName : null)),
    userUid && userUid !== actorUid ? auditName(db, userUid, value.userName) : null,
  ]);
  return {...value, atKst:auditTimeKst(value.at), actorUid, actorName, userUid,
    userName:userUid === actorUid ? actorName : userName};
}

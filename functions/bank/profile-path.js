import { HttpsError } from 'firebase-functions/v2/https';
import { normalizeRole } from './bank-roles.js';

export const routeRef = (db, uid) => db.collection('users/_directory/profileIds').doc(uid);

export function profileId(uid, data) {
  if (data.systemMerchant && data.boothProfileId) return data.boothProfileId;
  if (data.systemMerchant || ['settlement', 'shop', 'booth'].includes(data.role)) return uid;
  const studentId = String(data.studentId || '');
  const number = /^\d{1,10}$/.test(studentId) ? studentId : '';
  const grade = {admin1: 1, admin2: 2, admin3: 3}[normalizeRole(data.role)];
  if (grade) return 'admin' + grade + '-' + (number || uid);
  if (data.isTeacher || data.role === 'teacher') return 't-' + uid;
  return number || uid;
}

export async function readProfile(db, uid, tx) {
  const read = ref => tx ? tx.get(ref) : ref.get();
  const route = await read(routeRef(db, uid));
  const ref = db.collection('users').doc(route.get('profileId') || uid);
  const snap = await read(ref);
  assertProfileOwner(snap, uid);
  return snap;
}

export function assertProfileOwner(snap, uid) {
  if (snap.exists && (snap.get('uid') || snap.id) !== uid)
    throw new HttpsError('failed-precondition', '계정 경로가 다른 사용자와 충돌합니다.');
}

export async function profileRef(db, uid, tx) {
  return (await readProfile(db, uid, tx)).ref;
}

// tx.create protects against a concurrent claim on the same document ID.
export function relocateProfile(tx, db, uid, old, fields) {
  const data = {...old.data(), ...fields, uid};
  const id = profileId(uid, data);
  const next = db.collection('users').doc(id);
  if (id !== old.id) {
    tx.create(next, {...old.data(), uid});
    tx.delete(old.ref);
  }
  tx.update(next, {...fields, uid});
  tx.set(routeRef(db, uid), {profileId:id});
  return next;
}

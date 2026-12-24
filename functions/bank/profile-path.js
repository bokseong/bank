import { HttpsError } from 'firebase-functions/v2/https';
import { normalizeRole, staffRole } from './bank-roles.js';

export const routeRef = (db, uid) => db.collection('users/_directory/profileIds').doc(uid);

export function profileId(uid, data) {
  if (data.systemMerchant && data.boothProfileId) return data.boothProfileId;
  if (data.systemMerchant || ['settlement', 'shop', 'booth'].includes(data.role)) return uid;
  const studentId = String(data.studentId || '');
  const number = /^\d{1,10}$/.test(studentId) ? studentId : '';
  const role = normalizeRole(data.role);
  if (['admin1','support','council'].includes(role)) return role + '-' + (number || uid);
  if (data.isTeacher || data.role === 'teacher') return 't-' + uid;
  return number || uid;
}

const userRef = (db, uid, route) => db.collection('users').doc(route.get('profileId') || uid);

export async function readProfile(db, uid, tx) {
  const read = ref => tx ? tx.get(ref) : ref.get();
  const route = await read(routeRef(db, uid));
  const snap = await read(userRef(db, uid, route));
  assertProfileOwner(snap, uid);
  return snap;
}

export function assertProfileOwner(snap, uid) {
  if (snap.exists && (snap.get('uid') || snap.id) !== uid)
    throw new HttpsError('failed-precondition', '계정 경로가 다른 사용자와 충돌합니다.');
}

// Return verified profiles in input order, followed by the related documents.
export async function readProfiles(db, uids, tx, ...related) {
  const reader = tx || db;
  if (!uids.length) return related.length ? reader.getAll(...related) : [];
  const routes = await reader.getAll(...uids.map(uid => routeRef(db, uid)));
  const refs = routes.map((route, i) => userRef(db, uids[i], route));
  const snapshots = await reader.getAll(...refs, ...related);
  uids.forEach((uid, i) => assertProfileOwner(snapshots[i], uid));
  return snapshots;
}

// tx.create protects against a concurrent claim on the same document ID.
export function relocateProfile(tx, db, uid, old, fields) {
  const data = {...old.data(), ...fields, uid};
  if (staffRole(data.role) !== data.role) fields = {...fields, role:staffRole(data.role)};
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

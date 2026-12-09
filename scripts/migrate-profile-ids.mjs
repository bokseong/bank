import {initializeApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {profileId, relocateProfile, routeRef} from '../functions/profile-path.js';

const projectId = process.argv[2];
if (!projectId) throw Error('Usage: node scripts/migrate-profile-ids.mjs PROJECT [--apply]');
const apply = process.argv.includes('--apply');
const db = getFirestore(initializeApp({projectId}));
const users = db.collection('users');
const all = await users.get();
const targets = new Set();
const occupied = new Set(all.docs.map(snap => snap.id));
for (const snap of all.docs) {
  const uid = snap.get('uid') || snap.id;
  const id = profileId(uid, snap.data());
  if (targets.has(id) || (id !== snap.id && occupied.has(id)))
    throw Error('프로필 문서 ID 충돌이 있어 이전할 수 없습니다.');
  targets.add(id);
  if (id !== snap.id && (await snap.ref.listCollections()).length)
    throw Error('하위 컬렉션이 있는 프로필은 개별 이전이 필요합니다.');
}
let migrated = 0;
for (const original of all.docs) {
  const changed = await db.runTransaction(async tx => {
    const snap = await tx.get(original.ref);
    if (!snap.exists) return false;
    const uid = snap.get('uid') || snap.id;
    const route = await tx.get(routeRef(db, uid));
    const id = profileId(uid, snap.data());
    if (route.exists && route.get('profileId') !== snap.id) throw Error('UID 연결을 확인하세요.');
    if (snap.id === id && snap.get('uid') === uid && route.get('profileId') === id) return false;
    if (apply) relocateProfile(tx, db, uid, snap, {});
    return true;
  });
  if (changed) migrated++;
}
console.log({mode:apply?'applied':'preview', profiles:all.size, changes:migrated});
await db.terminate();

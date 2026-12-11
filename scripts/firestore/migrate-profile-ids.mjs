import {boothProfileId} from '../../functions/bank/booth-settlement.js';
import {initializeApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {profileId, relocateProfile, routeRef} from '../../functions/bank/profile-path.js';

const projectId = process.argv[2];
if (!projectId) throw Error('Usage: node scripts/firestore/migrate-profile-ids.mjs PROJECT [--apply]');
const apply = process.argv.includes('--apply');
const db = getFirestore(initializeApp({projectId}));
const users = db.collection('users');
const all = await users.get();
const booths = await db.collection('info/booths/items').get();
const primaryBooths = new Map();
for (const booth of booths.docs) {
  const uid = booth.get('merchantUid');
  if (!uid) continue;
  if (primaryBooths.has(uid)) throw Error('여러 부스가 한 정산 계정을 참조합니다.');
  primaryBooths.set(uid,booth);
}
function settlementFields(snap, booth) {
  if (!booth) return {};
  if (!snap.get('systemMerchant')) throw Error('부스의 정산 계정 연결을 확인하세요.');
  return {settlementBoothId:booth.id,boothProfileId:boothProfileId(booth.data())};
}
const targets = new Set();
const occupied = new Set(all.docs.map(snap => snap.id));
for (const snap of all.docs) {
  const uid = snap.get('uid') || snap.id;
  const id = profileId(uid, {...snap.data(),...settlementFields(snap,primaryBooths.get(uid))});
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
    const linked = primaryBooths.get(uid);
    const booth = linked ? await tx.get(linked.ref) : null;
    if (linked && booth.get('merchantUid') !== uid) throw Error('점검 중 부스 정산 연결이 변경되었습니다.');
    const fields = settlementFields(snap,booth);
    const id = profileId(uid, {...snap.data(),...fields});
    if (route.exists && route.get('profileId') !== snap.id) throw Error('UID 연결을 확인하세요.');
    if (snap.id === id && snap.get('uid') === uid && route.get('profileId') === id && Object.entries(fields).every(([key,value])=>snap.get(key)===value)) return false;
    if (apply) relocateProfile(tx, db, uid, snap, fields);
    return true;
  });
  if (changed) migrated++;
}
console.log({mode:apply?'applied':'preview', profiles:all.size, changes:migrated});
await db.terminate();

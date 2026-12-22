import {HttpsError} from 'firebase-functions/v2/https';
import roomCodes from '../booth-room-codes.json' with {type:'json'};
import {readProfile, relocateProfile, routeRef} from './profile-path.js';

export const isSharedBoothRoom = booth => booth.floor === 3 && booth.roomId === 'gym';

export function boothProfileId(booth) {
  const code = roomCodes[booth.floor + '/' + booth.roomId];
  if (!code) throw new HttpsError('failed-precondition','지도에서 부스 위치를 먼저 지정하세요.');
  return 'booth-' + code;
}

// merchantUid remains the permanent reference used in receipts and outstanding QR orders.
export async function assignSettlement(tx, db, boothRef, booth, linkedShop = null) {
  const id = boothRef.id==='council-donate' ? 'booth-donation'
    : ['council-photo','council-keyring'].includes(boothRef.id) || boothRef.id.startsWith('gym-') || boothRef.id.startsWith('booth-3200-gym-') || isSharedBoothRoom(booth)
      ? 'booth-'+boothRef.id : boothProfileId(booth);
  const destination = db.collection('users').doc(id);
  const uid = booth.merchantUid || linkedShop?.get('uid') || linkedShop?.id || db.collection('users').doc().id;
  const current = linkedShop || (booth.merchantUid ? await readProfile(db, uid, tx) : null);
  if (current && (!current.exists || (!linkedShop && !current.get('systemMerchant')) ||
      (current.get('settlementBoothId') && current.get('settlementBoothId') !== boothRef.id))) {
    throw new HttpsError('failed-precondition','부스와 정산 계정 연결을 확인하세요.');
  }
  if (current?.id === id && current.get('settlementBoothId') === boothRef.id) return uid;
  if (current?.id !== id && (await tx.get(destination)).exists) {
    throw new HttpsError('already-exists','이 위치에는 다른 정산 계정이 있습니다.');
  }
  const fields = {role:'settlement',systemMerchant:true,settlementBoothId:boothRef.id,boothProfileId:id};
  if (current) relocateProfile(tx, db, uid, current, fields);
  else {
    tx.create(destination,{...fields,uid,name:booth.name,status:'active',balance:0});
    tx.set(routeRef(db,uid),{profileId:id});
  }
  if (!booth.merchantUid) tx.update(boothRef,{merchantUid:uid});
  return uid;
}

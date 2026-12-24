// 키링 부스(council-keyring) 시연용 예약을 넣고 지운다.
//   node scripts/firestore/keyring-demo.mjs --project hs-bokseong            확인만(쓰지 않음)
//   node scripts/firestore/keyring-demo.mjs --project hs-bokseong --apply    넣기
//   node scripts/firestore/keyring-demo.mjs --project hs-bokseong --remove --apply    지우기
// 회원 uid·주문·거래 원장을 만들지 않으므로 잔액·매출·환불·알림에는 영향이 없다.
import {parseArgs} from 'node:util';
import {Firestore, FieldValue, Timestamp} from 'firebase-admin/firestore';
import {reservationCode} from '../../functions/bank/booth-wait.js';
import {catalogProducts} from '../../functions/bank/booth-products.js';
import {firestoreOptions} from './firestore-options.mjs';

const {values} = parseArgs({options:{
  project:{type:'string'}, 'cli-auth':{type:'boolean'}, apply:{type:'boolean'}, remove:{type:'boolean'},
}});
if (!values.project) throw Error('--project 프로젝트ID를 지정하세요.');

const BOOTH = 'council-keyring';
// [이름, 상태, 몇 분 전 예약, 수량]. 준비 순서대로 앞번호를 받는다.
const PEOPLE = [
  ['[시연] 김하늘','ready',24,1], ['[시연] 이바다','ready',21,2],
  ['[시연] 박구름','preparing',17,1], ['[시연] 최노을','preparing',14,3],
  ['[시연] 정가람','waiting',11,1], ['[시연] 강여울','held',9,1],
  ['[시연] 조마루','waiting',6,2], ['[시연] 윤새벽','waiting',3,1],
];
const db = new Firestore(await firestoreOptions(values.project, values['cli-auth']));
const boothRef = db.doc('info/booths/items/'+BOOTH);
const tickets = db.collection('reservation/'+BOOTH+'/tickets');
// 규칙에서 클라이언트 접근이 모두 막힌 위치. 지울 때 이 목록에 있는 예약만 지운다.
const record = db.doc('reservation/'+BOOTH+'/demo/reservations');

async function insert(tx) {
  const [boothSnap, prior] = await tx.getAll(boothRef, record);
  if (!boothSnap.exists) throw Error('키링 부스 문서가 없습니다. 부스 관리에서 키링 부스를 먼저 저장하세요.');
  if (prior.exists) throw Error('시연용 예약이 이미 있습니다. 먼저 --remove --apply로 지우세요.');
  const booth = boothSnap.data(), before = booth.lastNumber || 0;
  const live = await tx.get(tickets.where('status','in',['waiting','preparing','ready','held']));
  if (!live.empty) throw Error('실제 예약 '+live.size+'건이 진행 중이라 넣지 않았습니다. 시연 예약이 섞이면 실제 회원의 대기 순서가 밀립니다.');
  const products = catalogProducts(booth.products).filter(p => !p.soldOut);
  const rows = PEOPLE.map(([name, status, minutes, quantity], i) => {
    const number = before+i+1, rowId = reservationCode(BOOTH, number);
    const product = products[i % products.length];
    const items = product ? [{productId:product.productId, name:product.name, price:product.price, quantity}] : [];
    return {rowId, data:{demo:true, name, boothName:booth.name, number, reservationId:rowId, reservationNo:rowId,
      status, source:'boothReservation', free:false, items, menu:(product?.name || '키링')+' ×'+quantity,
      createdAt:Timestamp.fromMillis(Date.now()-minutes*60000)}};
  });
  if (values.apply) {
    for (const {rowId, data} of rows) tx.create(tickets.doc(rowId), data);
    tx.update(boothRef, {lastNumber:before+rows.length});
    tx.create(record, {before, last:before+rows.length, ids:rows.map(r=>r.rowId), createdAt:FieldValue.serverTimestamp()});
  }
  return rows.map(({rowId, data}) => [rowId, data.name, data.status, data.menu].join('  '));
}

async function remove(tx) {
  const [boothSnap, prior] = await tx.getAll(boothRef, record);
  if (!prior.exists) throw Error('지울 시연용 예약이 없습니다.');
  const {before, last, ids} = prior.data();
  const found = (await tx.getAll(...ids.map(id => tickets.doc(id)))).filter(snap => snap.get('demo') === true);
  if (values.apply) {
    for (const snap of found) tx.delete(snap.ref);
    // 그 뒤에 실제 예약이 번호를 받았으면 번호가 겹치지 않도록 되돌리지 않는다.
    if (boothSnap.get('lastNumber') === last) tx.update(boothRef, {lastNumber:before});
    tx.delete(record);
  }
  return found.map(snap => [snap.id, snap.get('name'), snap.get('status')].join('  '));
}

const lines = await db.runTransaction(values.remove ? remove : insert);
console.log(lines.join('\n'));
console.log((values.remove ? '삭제 ' : '추가 ')+lines.length+'건 '+(values.apply ? '완료' : '예정 (아직 쓰지 않음. --apply를 붙이면 실행)'));
await db.terminate();

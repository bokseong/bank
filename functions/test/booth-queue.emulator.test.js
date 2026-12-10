import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { festivalDesk } from '../bank/festival-desk.js';

test('reopen a booth and process any of its first ten active teams', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  initializeApp({projectId:process.env.GCLOUD_PROJECT});
  const db = getFirestore();
  const booth = db.collection('info/booths/items').doc();
  const rep = db.collection('users').doc();
  const member = db.collection('users').doc();
  await Promise.all([
    booth.set({name:'Test',visible:true,managerUids:[rep.id],products:[{name:'체험',price:0}],breakActive:true}),
    rep.set({role:'booth_rep',status:'active',boothSession:{boothId:booth.id,authTime:1}}),
    member.set({name:'Test',role:'member',status:'active'}),
  ]);
  const call = (uid, action, data = {}) => festivalDesk.run({
    auth:{uid,token:{auth_time:1}}, data:{boothId:booth.id,action,...data},
  });
  const reserve = () => call(member.id,'reserve',{operationId:'first',items:[{index:0,name:'체험',price:0,quantity:1}]});
  await assert.rejects(reserve, {code:'failed-precondition'});
  await call(rep.id,'rest',{minutes:0});
  assert.equal((await reserve()).status,'waiting');
  const batch = db.batch();
  for (let number = 2; number <= 11; number++) {
    batch.set(db.doc('reservation/'+booth.id).collection('tickets').doc(String(number)),{name:'Test',number,status:'preparing',source:'onsite'});
  }
  await batch.commit();
  const advance = (rowId,next) => call(rep.id,'advance',{rowId,next});
  const eligible = async () => (await call(rep.id,'queue')).rows.filter(row => row.next);
  assert.equal((await eligible()).length,10);
  assert.deepEqual((await eligible()).find(row=>row.number===10).alternatives,['held','no_show']);
  await assert.rejects(advance('11','held'), {code:'failed-precondition'});
  await assert.rejects(advance('11','no_show'), {code:'failed-precondition'});
  await assert.rejects(advance('11','ready'), {code:'failed-precondition'});
  await advance('10','ready');
  await advance('10','picked_up');
  const remaining = await eligible();
  assert.equal(remaining[0].status,'waiting');
  assert.equal(remaining.at(-1).number,11);
  await advance('11','ready');
  const worker = db.collection('users').doc();
  await worker.set({role:'field_admin',status:'active',workBooth:booth.id});
  assert.deepEqual((await call(worker.id,'queue')).rows.find(row=>row.number===11).alternatives,[]);
  await assert.rejects(call(worker.id,'advance',{rowId:'11',next:'held'}),{code:'failed-precondition'});
  await advance('11','held');
  await advance('11','no_show');
  await advance('11','picked_up');
  await advance('2','no_show');
  await advance('3','held');
  const updated = (await call(rep.id,'queue')).rows;
  assert.equal(updated.find(row=>row.number===11).status,'picked_up');
  assert.ok(updated.find(row=>row.number===2).missedAt);
  assert.deepEqual(updated.find(row=>row.number===3).alternatives,['no_show']);

  // 가장 최근 처리만, 화면에 보인 상태 그대로일 때 되돌린다.
  assert.equal(updated.find(row=>row.number===3).previous,'preparing');
  await assert.rejects(call(rep.id,'undo',{rowId:'3',status:'no_show'}),{code:'failed-precondition'});
  await call(rep.id,'undo',{rowId:'3',status:'held'});
  const restored = (await call(rep.id,'queue')).rows.find(row=>row.number===3);
  assert.equal(restored.status,'preparing');
  assert.equal(restored.previous,undefined);
  await assert.rejects(call(rep.id,'undo',{rowId:'3',status:'preparing'}),{code:'failed-precondition'});
  await call(rep.id,'undo',{rowId:'2',status:'no_show'});
  const back = (await call(rep.id,'queue')).rows.find(row=>row.number===2);
  assert.equal(back.status,'preparing');
  assert.equal(back.missedAt,null);
  // 현장 관리자는 본인이 누른 처리만 되돌린다.
  await assert.rejects(call(worker.id,'undo',{rowId:'11',status:'picked_up'}),{code:'failed-precondition'});

  // 1관리자도 본인 인증 뒤 아무 부스나 부스 모드로 들어갈 수 있다.
  const admin = db.collection('users').doc();
  await admin.set({role:'admin1',status:'active'});
  const adminCall = (time, action) => festivalDesk.run({auth:{uid:admin.id,token:{auth_time:time}}, data:{boothId:booth.id,action}});
  await adminCall(1,'challenge');
  await assert.rejects(adminCall(1,'enter'),{code:'failed-precondition'});
  await adminCall(Math.ceil(Date.now()/1000)+1,'enter');
  assert.equal((await admin.get()).data().boothSession.boothId,booth.id);
  await assert.rejects(call(member.id,'challenge'),{code:'permission-denied'});
});

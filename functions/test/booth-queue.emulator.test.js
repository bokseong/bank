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
    batch.set(db.doc('reservation/'+booth.id).collection('tickets').doc(String(number)),{name:'Test',number,status:'preparing'});
  }
  await batch.commit();
  const advance = (rowId,next) => call(rep.id,'advance',{rowId,next});
  const eligible = async () => (await call(rep.id,'queue')).rows.filter(row => row.next);
  assert.equal((await eligible()).length,10);
  await assert.rejects(advance('11','ready'), {code:'failed-precondition'});
  await advance('10','ready');
  await advance('10','picked_up');
  const remaining = await eligible();
  assert.equal(remaining[0].status,'waiting');
  assert.equal(remaining.at(-1).number,11);
  await advance('11','ready');
});

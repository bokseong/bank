import test from 'node:test';
import assert from 'node:assert/strict';
import { getFirestore } from 'firebase-admin/firestore';
import { manageAppreciation } from '../bank/index.js';

test('student appreciation counts are role restricted, cumulative and independent of bingo',async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore();
  const call=(uid,data)=>manageAppreciation.run({auth:{uid,token:{email_verified:true}},data});
  const search={action:'search',term:'같은이름'};
  const users=['admin1','admin2','admin3','member','booth_rep','teacher'];
  for (const [i,role] of users.entries()) {
    await db.doc('users/thanks-'+role).set({name:'같은이름',studentId:String(9100+i),role,status:'active',balance:100});
  }
  const actor='thanks-admin2',student='thanks-member';
  const target=db.doc('users/'+student);
  const bingo=db.doc('bingo/state/boards/'+student);
  await bingo.set({tickets:2});
  await db.doc('reservation/council/tickets/thanks-reserved').set({customerUid:student,studentName:'같은이름',studentIdNormalized:'9103',currentStatus:'waiting'});
  const rows=(await call(actor,search)).students;
  assert.deepEqual(rows.map(row=>row.uid),[student]);
  assert.equal((await call('thanks-admin1',search)).students.length,5);
  const data={action:'add',uid:student,studentId:'9103',name:'같은이름',quantity:2,expected:0};
  for(const role of users.slice(2)) for(const request of [search,data])
    await assert.rejects(call('thanks-'+role,request),{code:'permission-denied'});
  for(const quantity of [0,-1,1.5,'2']) await assert.rejects(call(actor,{...data,quantity}),{code:'invalid-argument'});
  await assert.rejects(call(actor,{...data,uid:'thanks-admin1',studentId:'9100'}));
  const results=await Promise.allSettled([call(actor,data),call(actor,data)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await call('thanks-admin1',{...data,expected:2,quantity:3})).count,5);
  assert.equal((await call(actor,{...search,term:'9103'})).students.find(row=>row.uid===student).count,5);
  assert.equal((await target.get()).get('balance'),100);
  assert.equal((await bingo.get()).get('tickets'),2);
  await target.update({status:'suspended'});
  await assert.rejects(call(actor,{...data,expected:5}));
  await Promise.all([...users.map(role=>db.doc('users/thanks-'+role).delete()),bingo.delete()]);
});

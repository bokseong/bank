import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {readProfiles} from '../bank/profile-path.js';
import {initialMemberView} from '../bank/index.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
const db=getFirestore();
const view=(uid,token={})=>initialMemberView.run({
  auth:{uid,token:{email_verified:true,...token}},data:{uid:'view-admin'}
});

test('startup batch isolates users, sessions and route changes',async()=>{
  await assert.rejects(async()=>initialMemberView.run({}),{code:'unauthenticated'});
  await assert.rejects(async()=>view('view-admin',{email_verified:false}),{code:'permission-denied'});
  const batch=db.batch();
  batch.set(db.doc('info/site'),{systemOpen:true},{merge:true});
  const ids=Array.from({length:80},(_,i)=>'view-'+i);
  for(const [balance,uid] of ids.entries()){
    batch.set(db.doc('users/_directory/profileIds/'+uid),{profileId:'route-'+uid});
    batch.set(db.doc('users/route-'+uid),{uid,balance,status:'active',role:'member'});
  }
  batch.set(db.doc('users/view-admin'),{uid:'view-admin',status:'active',role:'admin1'});
  batch.set(db.doc('users/_directory/profileIds/view-bad'),{profileId:'view-admin'});
  batch.set(db.doc('users/view-blocked'),{status:'suspended',role:'member'});
  await batch.commit();
  const [rows,wrong,blocked,missing]=await Promise.all([
    Promise.all(ids.map(uid=>view(uid))),view('view-bad'),view('view-blocked'),view('view-missing'),
    assert.rejects(view(ids[0],{passkeyLogin:'obsolete'}),{code:'permission-denied'})
  ]);
  assert.deepEqual([wrong,blocked,missing],[null,null,null]);
  assert.ok(rows.some(r=>r.connectionBurst === true));
  assert.ok(rows.some(r=>r.moderateBurst === true));
  const crowd = await Promise.all(Array.from({length:160}, (_,i)=>view(ids[i % ids.length])));
  assert.ok(crowd.some(r=>r.connectionBurst));
  assert.ok(crowd.every(r=>!r.moderateBurst));
  rows.forEach((r,i)=>{
    assert.equal(r.member.uid,ids[i]);
    assert.equal(r.member.balance,i);
    assert.equal(r.site.systemOpen,true);
  });
  const wallet=uid=>initialMemberView.run({auth:{uid,token:{email_verified:true}},data:{uid:'view-admin',balanceOnly:true}});
  const [limited,full]=await Promise.all([wallet(ids[1]),view(ids[0])]);
  assert.equal(full.site.systemOpen,true);
  assert.deepEqual(limited,{profileId:'route-view-1',wallet:{uid:ids[1],balance:1,balanceVersion:0,lastTransactionId:null}});
  assert.equal(await wallet('view-bad'),null);
  assert.equal(await wallet('view-blocked'),null);
  await db.doc('users/route-view-0').update({balance:505,balanceVersion:1,lastTransactionId:'receipt'});
  assert.deepEqual((await wallet(ids[0])).wallet,{uid:ids[0],balance:505,balanceVersion:1,lastTransactionId:'receipt'});
  const single = await view(ids[0]);
  assert.equal(single.connectionBurst,false);
  assert.equal(single.moderateBurst,false);
  assert.equal(single.member.balance,505);
  await db.doc('users/_directory/profileIds/view-0').update({profileId:'view-admin'});
  assert.equal(await view(ids[0]),null);
});

test('profile batch reads routes once, preserves order and checks each owner', async () => {
  const ids = Array.from({length: 40}, (_, i) => 'batch-user-' + i);
  const route = db.doc('users/_directory/profileIds/' + ids[1]);
  const batch = db.batch();
  batch.set(route, {profileId: 'batch-moved'});
  batch.set(db.doc('users/batch-moved'), {uid: ids[1]});
  batch.set(db.doc('users/' + ids[0]), {uid: ids[0]});
  await batch.commit();
  await db.runTransaction(async tx => {
    const sizes = [];
    const reader = {getAll(...refs) {
      sizes.push(refs.length);
      return tx.getAll(...refs);
    }};
    assert.deepEqual(await readProfiles(db, [], reader), []);
    const docs = await readProfiles(db, ids, reader, db.doc('info/site'));
    assert.deepEqual(sizes, [40, 41]);
    assert.equal(docs[0].id, ids[0]);
    assert.equal(docs[1].id, 'batch-moved');
    assert.equal(docs[2].exists, false);
    assert.equal(docs.at(-1).ref.path, 'info/site');
  });
  await route.update({profileId: ids[0]});
  await assert.rejects(readProfiles(db, ids), {code: 'failed-precondition'});
});

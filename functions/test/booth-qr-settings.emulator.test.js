import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk, listManagedFestivalBooths, saveFestivalBooth} from '../bank/index.js';

// 현장 QR 설정은 관리자 등급과 부스 대표의 현재 부스 모드를 확인한다.
test('on-site QR settings are limited to each staff member\'s own booth', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):/);
  const db = getFirestore();
  await db.doc('info/booths/items/qr-mine').set({managerUids:['qr-rep'],floor:2,roomId:'c1-2'});
  await db.doc('info/booths/items/qr-other').set({managerUids:[],floor:2,roomId:'c1-3'});
  await db.doc('users/qr-field').set({role:'field_admin',status:'active',workBooth:'qr-mine'});
  await db.doc('users/qr-rep').set({role:'booth_rep',status:'active',boothSession:{boothId:'qr-mine',authTime:7}});
  await db.doc('users/qr-admin').set({role:'admin1',status:'active'});
  const run = (uid, boothId, enabled, authTime = 7) => festivalDesk.run({auth:{uid,token:{email_verified:true,auth_time:authTime}},data:{action:'setOnsiteQrEnabled',boothId,enabled}});
  await assert.rejects(run('qr-field','qr-mine',false),{code:'permission-denied'});
  await assert.rejects(run('qr-field','qr-other',false),{code:'permission-denied'});
  assert.deepEqual(await run('qr-field','council',false),{enabled:false});
  assert.deepEqual(await run('qr-admin','council',false),{enabled:false});
  assert.deepEqual(await run('qr-rep','qr-mine',true),{enabled:true});
  await assert.rejects(run('qr-rep','qr-other',false),{code:'permission-denied'});
  await assert.rejects(run('qr-rep','qr-mine',false,8),{code:'permission-denied'});
  assert.deepEqual(await run('qr-admin','qr-other',false),{enabled:false});
  assert.equal((await db.doc('info/booths/items/qr-other').get()).get('onsiteQrEnabled'),false);
});

for (const role of ['admin2','admin3']) test(role+' configures only the two fixed catalogs',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid='council-settings-'+role;
  const auth={uid,token:{email_verified:true,auth_time:3}};
  const save=data=>saveFestivalBooth.run({auth,data});
  await db.doc('users/'+uid).set({role,status:'active'});
  const ids=['council-keyring','council-photo'];
  for(const id of ids){
    const ref=db.doc('info/booths/items/'+id), original=await ref.get();
    t.after(()=>original.exists?ref.set(original.data()):ref.delete());
    const location={floor:1,roomId:id==='council-photo'?'garden':'steam'};
    await ref.set({...location,name:id,managerUids:[],products:[]});
    const data={id,...location,name:id,visible:true,products:[{name:'체험',price:500}]};
    await save(data);
    assert.equal((await ref.get()).get('products')[0].price,500);
    assert.equal((await ref.get()).get('visible'),true);
    await assert.rejects(save({...data,bingoSpot:'donation'}),{code:'permission-denied'});
  }
  const result=await listManagedFestivalBooths.run({auth});
  assert.equal(result.admin,false);
  assert.deepEqual(result.booths.filter(b=>!b.donationQrEligible).map(b=>b.id).sort(),ids);
  const choices=await festivalDesk.run({auth,data:{action:'choices'}});
  assert.deepEqual(choices.booths.map(b=>b.id).sort(),ids);
  const {updateSettings}=await import('../reservation/index.js');
  await assert.rejects(updateSettings.run({auth,data:{}}),{code:'permission-denied'});
  for(const id of ['', 'qr-other', 'council-donate']) await assert.rejects(save({id,name:'시험',products:[]}),{code:'permission-denied'});
});

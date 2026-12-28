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

test('booth mode changes onsite, reservation and rest together',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), ref=db.doc('info/booths/items/mode-mine'), council=db.doc('reservation/council/settings/onsiteQr');
  const before=await council.get();
  t.after(async()=>{ await ref.delete(); if(before.exists) await council.set(before.data()); else await council.delete(); });
  await ref.set({name:'상태 부스',managerUids:['mode-rep'],floor:2,roomId:'c1-2',visible:true,products:[{name:'체험',price:100}]});
  await db.doc('users/mode-rep').set({role:'booth_rep',status:'active',boothSession:{boothId:'mode-mine',authTime:7}});
  await db.doc('users/mode-member').set({role:'member',status:'active'});
  await db.doc('users/mode-support').set({role:'support',status:'active'});
  const run=(uid,action,data={},boothId='mode-mine')=>festivalDesk.run({auth:{uid,token:{email_verified:true,auth_time:7}},data:{action,boothId,...data}});
  const mode=(value,minutes)=>run('mode-rep','setBoothMode',{mode:value,minutes});
  const flags=async()=>{const d=(await ref.get()).data();return [d.onsiteQrEnabled,d.reservationEnabled];};
  assert.deepEqual(await mode('onsite'),{enabled:true,reservationEnabled:false,breakUntil:0});
  assert.deepEqual(await flags(),[true,false]);
  // 휴식은 쉬기 전 방식을 남겨 두고 새 결제를 막는다.
  const rest=await mode('rest',10);
  assert.ok(rest.breakUntil>Date.now()+590000);
  assert.deepEqual(await flags(),[true,false]);
  await assert.rejects(run('mode-rep','order',{items:[{index:0,name:'체험',price:100,quantity:1}]}),{code:'failed-precondition'});
  // 현장만 → 예약만도 한 번에 바뀌고 휴식이 끝난다.
  await mode('book');
  assert.deepEqual(await flags(),[false,true]);
  assert.equal((await ref.get()).get('breakUntil'),0);
  await mode('all');
  assert.deepEqual(await flags(),[true,true]);
  for(const [value,minutes] of [['none'],[undefined],['rest'],['rest',0],['rest',1441],['rest',1.5]]) await assert.rejects(mode(value,minutes),{code:'invalid-argument'});
  await assert.rejects(run('mode-member','setBoothMode',{mode:'book'}),{code:'permission-denied'});
  await assert.rejects(run('mode-rep','setBoothMode',{mode:'book'},'council'),{code:'permission-denied'});
  assert.equal((await run('mode-support','setBoothMode',{mode:'book'},'council')).enabled,false);
  await assert.rejects(run('mode-support','setBoothMode',{mode:'rest',minutes:10},'council'),{code:'invalid-argument'});
  // 알림 기준과 기존 QR 접수는 받을 방식을 건드리지 않고 따로 저장한다.
  await mode('onsite');
  assert.deepEqual(await run('mode-rep','setQueueSettings',{alertAhead:3}),{alertAhead:3});
  assert.deepEqual(await run('mode-rep','setQueueSettings',{acceptIssuedQr:false}),{acceptIssuedQr:false});
  await assert.rejects(run('mode-rep','setQueueSettings',{}),{code:'invalid-argument'});
  await assert.rejects(run('mode-rep','setQueueSettings',{acceptIssuedQr:'no'}),{code:'invalid-argument'});
  assert.deepEqual(await run('mode-rep','onsiteQrSettings'),{enabled:true,reservationEnabled:false,alertAhead:3,acceptIssuedQr:false});
});

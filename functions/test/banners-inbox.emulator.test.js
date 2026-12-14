import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {getFunctions} from 'firebase-admin/functions';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalBanners,waitAlertSettings,createTopUpOrderV2,claimQueuedTopUpOrderV2,topupQueueChanged} from '../bank/index.js';
import {trustedJob} from '../bank/banners.js';
import {ledgerNotice,remember} from '../bank/inbox.js';
import {topupNotice} from '../bank/wait-alerts.js';
import webpush from 'web-push';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore(),a='banner-admin',b='banner-member';
const run=(fn,uid,data)=>fn.run({auth:{uid,token:{}},data});
async function seed(uid,role='member') {
  await db.doc('users/'+uid).set({uid,role,status:'active',balance:0});
}
test('only the main Pages workflow qualifies for publication',()=>{
  const claims={repository:'bokseong/bank',repository_id:'1446561706',event_name:'push',
    iss:'https://token.actions.githubusercontent.com',aud:'bokseong-bank-pages',ref:'refs/heads/main',
    workflow_ref:'bokseong/bank/.github/workflows/deploy-pages.yml@refs/heads/main',exp:150,iat:50,nbf:50};
  assert.equal(trustedJob(claims,100),true);
  for(const invalid of [{event_name:'pull_request'},{exp:99},{workflow_ref:'other'},{aud:'other'},{repository_id:1}])
    assert.equal(trustedJob({...claims,...invalid},100),false);
});

test('banner admin, order, times, visibility, booth links, publication and deletion',async()=>{
  await seed(a,'admin1'); await seed(b,'admin2');
  const call=data=>run(festivalBanners,a,data);
  const list=()=>run(festivalBanners,b,{action:'list'}).then(r=>r.items);
  await assert.rejects(run(festivalBanners,b,{action:'manage'}),{code:'permission-denied'});
  const root=db.doc('info/banners');
  const boothId='banner-booth';
  await db.doc('info/booths/items/'+boothId).set({name:'Test'});
  const jpeg=readFileSync(new URL('../../frontend/public/images/bokseong_cl.jpg',import.meta.url)).toString('base64');
  const data={action:'save',alt:'one',boothId,version:0,jpeg,start:null,end:null,published:true};
  await assert.rejects(call({...data,boothId:'missing'}),{code:'invalid-argument'});
  await assert.rejects(call({...data,jpeg:'not-an-image'}),{code:'invalid-argument'});
  await assert.rejects(call({...data,start:500,end:400}),{code:'invalid-argument'});
  await call(data);
  await assert.rejects(call(data),{code:'aborted'});
  assert.deepEqual(await list(),[]);
  const id='banner-001', hash=(await root.collection('items').doc(id).get()).get('hash');
  await root.update({live:[hash],dirty:false});
  assert.equal((await list())[0].href,'festival/?booth='+boothId);
  await call({...data,version:1,alt:'two'});
  await call({action:'move',id,version:2,direction:1});
  assert.deepEqual((await list()).map(b=>b.alt),['two','one']);
  await call({...data,id,version:3,published:false});
  assert.equal((await list()).length,1);
  await call({...data,id,version:4,start:Date.now()+60000});
  assert.equal((await list()).length,1);
  await call({...data,id,version:5,end:Date.now()-1});
  assert.equal((await list()).length,1);
  await call({action:'delete',id,version:6});
  assert.equal((await root.collection('uploads').get()).size,1);
  await call({action:'delete',id:'banner-002',version:7});
  assert.equal((await root.collection('uploads').get()).size,0);
  assert.equal((await call({action:'list'})).initialized,true);
});

test('inbox ownership, deduplication and read acknowledgements with push disabled',async()=>{
  await seed(b);
  const get=(data={})=>run(waitAlertSettings,b,{action:'inbox',...data});
  const ref=db.doc('bank/topup/topUpOrders/inbox-test');
  await ref.set({status:'pending',uid:b,expiresAt:new Date(Date.now()+50000)});
  await db.doc('reservation/_alerts/waitAlertSettings/'+b).set({enabled:false});
  await topupNotice(db,ref,'review');
  await topupNotice(db,ref,'review');
  const {items}=await get();
  assert.equal(items.length,1);
  await assert.rejects(get({uid:a}),{code:'failed-precondition'});
  await ledgerNotice(db,{data:()=>({type:'refund',payerUid:b,amount:400}),ref:{path:'transactions/test'}});
  const after=await get({read:[items[0].id]});
  assert.equal(after.items[0].title,'환불 완료');
  assert.deepEqual(after.items.map(n=>n.read),[false,true]);
  await db.doc('users/'+b).update({withdrawalId:'withdraw'});
  await remember(db,b,'late','late','late','history.html');
  await assert.rejects(get(),{code:'permission-denied'});
  assert.equal((await db.doc('reservation/_alerts/inboxes/'+b).get()).get('items').length,2);
  await ref.delete();
});

test('clear displayed inbox items only, including read ones, without restoring delivery retries',async()=>{
  const uid='inbox-clear-test';
  await seed(uid);
  const call=data=>run(waitAlertSettings,uid,{action:'inbox',uid,...data});
  const ref=db.doc('reservation/_alerts/inboxes/'+uid);
  const add=key=>remember(db,uid,key,key,'message-'+key,'history.html');
  await add('first');
  await add('second');
  const clear=(await call()).items.map(n=>n.id);
  assert.equal(clear.length,2);
  assert.deepEqual((await call({read:[clear[0]]})).items.map(n=>n.read),[true,false]);
  await assert.rejects(call({uid:a,clear}),{code:'failed-precondition'});
  for(const invalid of [true,[],['invalid'],Array(41).fill(clear[0])])
    await assert.rejects(call({clear:invalid}),{code:'invalid-argument'});
  await add('new');
  const result=await call({clear});
  assert.deepEqual(result.items.map(n=>n.title),['new']);
  assert.equal(result.items[0].read,false);
  assert.deepEqual(await call({clear}),result);
  await add('first');
  assert.deepEqual(await call(),result);
  assert.ok(!JSON.stringify((await ref.get()).data()).includes('message-first'));
  await call({read:[result.items[0].id]});
  await call({clear:[result.items[0].id]});
  assert.deepEqual((await ref.get()).get('items'),[]);
  await add('third');
  await add('second');
  assert.deepEqual((await call()).items.map(n=>n.title),['third']);
});

test('away head receives a bounded offer, timeout allows next claimant and blocks stale claims',async t=>{
  const first='away-a',second='away-b';
  await seed(first);await seed(second);
  await db.doc('info/site').set({autoTopupEnabled:true,systemOpen:true});
  const batch=db.batch(),slot=i=>db.doc('bank/topup/topupAmountLocks/'+i);
  for(let i=14970;i<=15000;i++) batch.set(slot(i),{state:'reserved',reuseAfter:new Date(Date.now()+600000)});
  await batch.commit();
  const make=uid=>run(createTopUpOrderV2,uid,{packageQuantities:{15000:1}});
  const x=await make(first),y=await make(second);
  const q=db.doc('bank/topup/topUpOrderQueues/'+x.queueId);
  const beforeOffer=await q.get();
  await slot(14999).update({state:'paid'});
  await topupQueueChanged.run({data:{before:{get:()=> 'pending'},after:{data:()=>({status:'paid',requestedPoints:15000})}},params:{kind:'topUpOrders'}});
  const result=await run(claimQueuedTopUpOrderV2,first,{resume:true,accept:false});
  assert.ok(result.offerUntil>Date.now() && result.offerUntil<=Date.now()+30000);
  await db.doc('reservation/_alerts/waitAlertSettings/'+first).set({enabled:true});
  await db.doc('reservation/_alerts/waitPushDevices/away-test').set({uid:first});
  const original=webpush.sendNotification, sent=[];
  webpush.sendNotification=async (_,payload)=>sent.push(JSON.parse(payload));
  t.after(()=>{webpush.sendNotification=original;});
  const tasks=new Map();
  t.mock.method(getFunctions(),'taskQueue',name=>{
    assert.equal(name,'locations/asia-northeast3/functions/expireTopupOffer');
    return {enqueue:async(data,options)=>{
      assert.deepEqual(data,{queueId:q.id,until:result.offerUntil});
      assert.ok(options.scheduleTime.getTime()>=result.offerUntil);
      if(tasks.has(options.id)) throw Object.assign(new Error('duplicate'),{code:'functions/task-already-exists'});
      tasks.set(options.id,data);
    }};
  });
  const offered={data:{before:beforeOffer,after:await q.get()},params:{kind:'topUpOrderQueues'}};
  await topupQueueChanged.run(offered);
  await topupQueueChanged.run(offered);
  assert.equal(tasks.size,1);
  assert.equal(sent.length,1);
  for (const status of [403,404,503]) {
    getFunctions().taskQueue.mock.mockImplementation(()=>({enqueue:async()=>{
      throw Object.assign(new Error('task unavailable'),{httpResponse:{status}});
    }}));
    if (status===503) await assert.rejects(topupQueueChanged.run(offered),/task unavailable/);
    else await topupQueueChanged.run(offered);
  }
  assert.equal(sent.length,1);
  await q.update({expiresAt:new Date(Date.now()-1)});
  assert.equal((await run(claimQueuedTopUpOrderV2,second,{queueId:y.queueId})).transferAmount,14999);
  assert.equal((await run(claimQueuedTopUpOrderV2,first,{queueId:x.queueId})).closed,true);
  for(let i=14970;i<=15000;i++) await slot(i).delete();
});

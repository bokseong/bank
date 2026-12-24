import {handleBanners,notifyBannerReview} from '../bank/banners.js';
import sharp from 'sharp';
import test from 'node:test';
import assert from 'node:assert/strict';
import {getFunctions} from 'firebase-admin/functions';
import {getFirestore} from 'firebase-admin/firestore';
import {provisionUserProfile,notifyBoothRefund,notifyRefundDeclined,festivalBanners,waitAlertSettings,createTopUpOrderV2,claimQueuedTopUpOrderV2,topupQueueChanged} from '../bank/index.js';
import {bannerPath} from '../bank/banner-path.js';
import {ledgerNotice,remember} from '../bank/inbox.js';
import {notifyPersonal,topupNotice} from '../bank/wait-alerts.js';
import webpush from 'web-push';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
const db=getFirestore(),a='banner-admin',b='banner-member';
const run=(fn,uid,data)=>fn.run({auth:{uid,token:{email_verified:true,}},data});
async function seed(uid,role='member') {
  await db.doc('users/'+uid).set({uid,role,status:'active',balance:0});
}
test('banner filenames are local images',()=>{
  for (const name of ['../image.png','a/b.jpg','a.svg','https://host/x.jpg','a%2Fz.jpg','a.png?x=1'])
    assert.equal(bannerPath(name),'');
});

test('banner admin, order, times, visibility, booth links, publication and deletion',async()=>{
  await seed(a,'admin1'); await seed(b,'admin2');
  const call=data=>run(festivalBanners,a,data);
  const list=()=>run(festivalBanners,b,{action:'list'}).then(r=>r.items);
  await seed('banner-third','admin3');
  await assert.rejects(run(festivalBanners,'banner-third',{action:'manage'}),{code:'permission-denied'});
  await assert.rejects(run(festivalBanners,b,{action:'manage'}),{code:'permission-denied'});
  const root=db.doc('info/banners');
  const boothId='banner-booth';
  await db.doc('info/booths/items/'+boothId).set({name:'Test'});
  const filename='학교 축제.png';
  const data={action:'save',alt:'one',boothId,version:0,filename,start:null,end:null,published:true};
  await assert.rejects(call({...data,boothId:'missing'}),{code:'invalid-argument'});
  await assert.rejects(call({...data,filename:'not-an-image'}),{code:'invalid-argument'});
  await assert.rejects(call({...data,start:500,end:400}),{code:'invalid-argument'});
  await assert.rejects(run(festivalBanners,b,data),{code:'permission-denied'});
  // Existing GitHub images remain editable, but new banners require a file.
  await assert.rejects(call(data),{code:'invalid-argument'});
  await root.set({version:1,next:2});
  await root.collection('items').doc('banner-001').set({alt:'one',boothId,filename,start:null,end:null,published:true,order:1});
  await assert.rejects(call(data),{code:'aborted'});
  const id='banner-001';
  assert.equal((await root.collection('items').doc(id).get()).get('filename'),filename);
  assert.equal((await list())[0].image,'posters/'+encodeURIComponent(filename));
  assert.equal((await list())[0].href,'festival/?booth='+boothId);
  await root.collection('items').doc('banner-002').set({alt:'two',boothId,filename,start:null,end:null,published:true,order:2});
  await root.update({version:2,next:3});
  await call({action:'move',id,version:2,direction:1});
  assert.deepEqual((await list()).map(b=>b.alt),['two','one']);
  await call({...data,id,version:3,published:false});
  assert.equal((await list()).length,1);
  await call({...data,id,version:4,start:Date.now()+60000});
  assert.equal((await list()).length,1);
  await call({...data,id,version:5,end:Date.now()-1});
  assert.equal((await list()).length,1);
  await call({action:'delete',id,version:6});
  assert.equal((await root.collection('uploads').get()).size,0);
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

test('only the pinned Auth account can bootstrap, including with a verified address',async()=>{
  await assert.rejects(provisionUserProfile.run({auth:{uid:'not-the-owner',token:{email_verified:true}},
    data:{bootstrapRoot:true}}),{code:'permission-denied'});
  assert.equal((await db.doc('users/not-the-owner').get()).exists,false);
});

test('refund approvals, refusals and charge alerts reach inbox and subscribed devices once',async t=>{
  const buyer='notice-buyer',manager='notice-manager',admin='notice-admin';
  const sent=[];
  t.mock.method(webpush,'sendNotification',async (_,payload)=>sent.push(JSON.parse(payload)));
  for(const [uid,role] of [[buyer,'member'],[manager,'booth_rep'],[admin,'admin1']]) {
    await seed(uid,role);
    await db.doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:true});
    await db.doc('reservation/_alerts/waitPushDevices/'+uid).set({uid});
  }
  const get=async uid=>(await db.doc('reservation/_alerts/inboxes/'+uid).get()).get('items');
  await db.doc('info/booths/items/notice-test').set({name:'축제',managerUids:[manager]});
  for(const [boothId,recipient] of [['notice-test',manager],['council',admin]]) {
    const ref=db.doc('bank/ledger/cancellationRequests/notice-'+boothId);
    await ref.set({boothId,payerUid:buyer,status:'awaiting_consent',kind:'refund'});
    const before=await ref.get();
    for(let n=0;n<2;n++) await notifyBoothRefund.run({data:before});
    assert.equal((await get(recipient)).length,1);
    assert.equal(sent.filter(x=>x.uid===recipient && x.refund).length,1);
    await ref.update({status:'declined'});
    const after=await ref.get();
    for(let n=0;n<2;n++) await notifyRefundDeclined.run({data:{before,after}});
    await ref.delete();
  }
  const payment=db.doc('bank/ledger/transactions/notice-return');
  await payment.set({type:'refund',payerUid:buyer,amount:777});
  for(let i=0;i<2;i++) await ledgerNotice(db,await payment.get(),notifyPersonal);
  await payment.delete();
  const order=db.doc('bank/topup/topUpOrders/notice-charge'),until=Date.now()+60000;
  await order.set({uid:buyer,status:'pending',expiresAt:new Date(until)});
  await topupNotice(db,order,'assigned',until);
  await order.update({collectorReviewId:'review'});
  await topupNotice(db,order,'review');
  await order.delete();
  const titles=['환불 거절','환불 거절','환불 완료','입금 금액 배정','입금 확인 중'];
  assert.deepEqual(sent.filter(x=>x.uid===buyer).map(x=>x.title),titles);
  assert.deepEqual((await get(buyer)).map(x=>x.title).reverse(),titles);
  assert.ok(!sent.some(x=>x.body?.includes('777')));
  for(const uid of [buyer,manager,admin]) {
    await db.doc('reservation/_alerts/waitPushDevices/'+uid).delete();
    await db.doc('users/'+uid).delete();
  }
});

test('push errors preserve the ledger and inbox, bound retries and isolate devices',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid='push-retry-member';
  const alerts=db.doc('reservation/_alerts'), devices=alerts.collection('waitPushDevices');
  await db.doc('users/'+uid).set({uid,role:'member',status:'active',balance:123});
  await alerts.collection('waitAlertSettings').doc(uid).set({enabled:true});
  const codes=[200,400,401,403,404,410,429,503];
  for(const code of codes) await devices.doc('push-test-'+code).set({uid,subscription:{code}});
  const renewed=devices.doc('push-renewed');
  await renewed.set({uid,subscription:{code:410,renew:true}});
  const calls={};
  t.mock.method(webpush,'sendNotification',async sub=>{
    if(sub.renew){
      await renewed.set({uid,subscription:{code:200}});
      throw Object.assign(new Error('expired'),{statusCode:410});
    }
    const code=sub.code;
    calls[code]=(calls[code]||0)+1;
    if(code!==200) throw Object.assign(new Error('provider failure'),{statusCode:code});
  });
  const payment=db.doc('bank/ledger/transactions/push-test');
  await payment.set({type:'payment',payerUid:uid,amount:50});
  const send=async()=>ledgerNotice(db,await payment.get(),notifyPersonal);
  await assert.rejects(send());
  await assert.rejects(send());
  await send();
  await send();
  for(const code of codes){
    assert.equal(calls[code],code>=429?3:1);
    assert.equal((await devices.doc('push-test-'+code).get()).exists,![404,410].includes(code));
  }
  assert.equal((await renewed.get()).get('subscription.code'),200);
  const receipts=await payment.collection('devices').get();
  assert.equal(receipts.docs.filter(d=>d.get('state')==='failed').length,8);
  assert.equal((await alerts.collection('inboxes').doc(uid).get()).get('items').length,1);
  assert.equal((await payment.get()).get('amount'),50);
  assert.equal((await db.doc('users/'+uid).get()).get('balance'),123);
});

test('private banner uploads require active assignment and admin1 review',async t=>{
  const sent=[];
  t.mock.method(webpush,'sendNotification',async (_,payload)=>sent.push(JSON.parse(payload)));
  const deliver=async()=>{
    const jobs=await db.collection('info/banners/notifications').get();
    for(const data of jobs.docs){
      await notifyBannerReview.run({data});
      await notifyBannerReview.run({data});
    }
  };
  const inbox=async uid=>(await db.doc('reservation/_alerts/inboxes/'+uid).get()).get('items')||[];
  const rep='banner-rep',boothId='banner-submission',other='banner-other';
  await seed(rep,'booth_rep');
  await seed(a,'admin1');
  for(const uid of [a,rep]){
    const device=db.doc('reservation/_alerts/waitPushDevices/'+uid);
    await device.set({uid});
    t.after(()=>device.delete());
    await db.doc('reservation/_alerts/waitAlertSettings/'+uid).set({enabled:true});
  }
  await db.doc('users/'+rep).update({boothSession:{boothId,authTime:123}});
  const booth=db.doc('info/booths/items/'+boothId);
  await booth.set({managerUids:[rep],name:'Test'});
  await db.doc('info/booths/items/'+other).set({managerUids:[]});
  const files=new Map(), storage={
    async put(buf){assert.equal((await sharp(buf).metadata()).format,'webp');const key='file'+files.size;files.set(key,buf);return key;},
    async remove(key){files.delete(key);},
    async url(key){assert.ok(files.has(key));return 'https://storage.googleapis.com/'+key;}
  };
  const call=(uid,data)=>handleBanners({auth:{uid,token:{auth_time:123,email_verified:true}},data},storage);
  const imageData=(await sharp({create:{width:4,height:4,channels:3,background:'red'}}).png().toBuffer()).toString('base64');
  const request={action:'submit',alt:'booth banner',boothId,imageData,published:true};
  await assert.rejects(call(rep,{...request,boothId:other}),{code:'permission-denied'});
  await assert.rejects(call(rep,{...request,imageData:'not-image'}),{code:'invalid-argument'});
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>').toString('base64');
  const avif=(await sharp({create:{width:4,height:4,channels:3,background:'red'}}).avif().toBuffer()).toString('base64');
  for(const bad of [svg,avif]) await assert.rejects(call(rep,{...request,imageData:bad}),{code:'invalid-argument'});
  await assert.rejects(call(rep,{...request,preferredTime:'x'.repeat(101)}),{code:'invalid-argument'});
  const first=await call(rep,request);
  await call(rep,{action:'cancel',boothId,revision:first.revision});
  await deliver();
  assert.equal(sent.length,0);
  assert.equal(files.size,0);
  request.preferredTime='점심시간';
  await call(rep,request);
  await assert.rejects(call(rep,{action:'cancel',boothId,revision:first.revision}),{code:'aborted'});
  await deliver();
  assert.equal(sent.length,1);
  assert.equal(sent[0].uid,a);
  assert.equal((await inbox(a))[0].page,'admin.html#banners');
  assert.equal((await call(rep,{action:'mine',boothId})).pending.preferredTime,'점심시간');
  await assert.rejects(call(rep,request),{code:'already-exists'});
  const list=()=>call(b,{action:'list'}).then(x=>x.items);
  assert.equal((await list()).length,0);
  assert.equal((await call(rep,{action:'mine',boothId})).pending.alt,request.alt);
  const review=async()=>{
    const {submissions,version}=await call(a,{action:'manage'});
    assert.equal(submissions[0].preferredTime,request.preferredTime);
    return {action:'approve',version,boothId,revision:submissions[0].revision};
  };
  const payload=await review();
  await assert.rejects(call(b,payload),{code:'permission-denied'});
  await assert.rejects(call(rep,payload),{code:'permission-denied'});
  await booth.update({managerUids:[]});
  await assert.rejects(call(a,payload),{code:'invalid-argument'});
  await assert.rejects(call(a,{...payload,action:'reject',reason:'  '}),{code:'invalid-argument'});
  await call(a,{...payload,action:'reject',reason:'시간 변경 필요'});
  await deliver();
  assert.ok((await inbox(rep))[0].body.includes('시간 변경 필요'));
  assert.equal(sent[1].title,'홈 배너 반려');
  assert.ok(!JSON.stringify(sent[1]).includes('시간 변경 필요'));
  assert.equal(files.size,0);
  await booth.update({managerUids:[rep]});
  await call(rep,request);
  const proposal=await review();
  const approved=await call(a,{...proposal,published:true});
  await assert.rejects(call(rep,{action:'cancel',boothId,revision:proposal.revision}),{code:'aborted'});
  await deliver();
  assert.equal(sent[2].title,'홈 배너 승인');
  assert.equal((await inbox(rep))[0].title,'홈 배너 승인');
  assert.equal((await list()).length,0);
  const {items}=await call(a,{action:'manage'});
  const publish={action:'publish',version:approved.version,id:items[0].id,published:true};
  await assert.rejects(call(rep,publish),{code:'permission-denied'});
  const visible=await call(a,publish);
  const [item]=await list();
  assert.equal(item.image,'https://storage.googleapis.com/file0');
  assert.equal(item.href,'festival/?booth='+boothId);
  assert.equal(item.object,undefined);
  assert.equal(item.preferredTime,undefined);
  const hidden=await call(a,{...publish,version:visible.version,published:false});
  assert.equal((await list()).length,0);
  const removed=await call(a,{action:'delete',version:hidden.version,id:item.id});
  assert.equal(files.size,0);
  const saved=await call(a,{action:'save',imageData,version:removed.version,boothId,alt:'admin',published:true,start:null,end:null});
  assert.equal((await list()).length,1);
  await call(a,{action:'delete',version:saved.version,id:(await list())[0].id});

  // Race the same revision. Exactly one decision can own the uploaded image.
  const last=await call(rep,request);
  const reviewData=await review();
  const race=await Promise.allSettled([call(rep,{action:'cancel',boothId,revision:last.revision}),call(a,reviewData)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.find(x=>x.status==='rejected').reason.code,'aborted');
  assert.equal((await call(rep,{action:'mine',boothId})).pending,null);
  const final=await call(a,{action:'manage'});
  assert.equal(final.items.length,files.size);
  if(final.items.length)await call(a,{action:'delete',version:final.version,id:final.items[0].id});
  await deliver();
});

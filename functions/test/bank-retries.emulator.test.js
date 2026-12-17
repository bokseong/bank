import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getFirestore, Timestamp, FieldValue} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';
import webpush from 'web-push';
import {adjustUserBalance, deleteOwnProfile, confirmTopUpOrderV2, processOrderPayment, sendWaitPush} from '../bank/index.js';

const run=(handler,uid,data={})=>handler.run({auth:{uid,token:{email_verified:true,auth_time:Math.floor(Date.now()/1000)}},data});
test('bank retries, expired unpaid transfers, booth QR policy and withdrawal',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  t.after(()=>getDatabase().goOffline());
  const db=getFirestore(), council=getFirestore();
  const user=db.doc('users/test-member'), shop=db.doc('users/test-shop'), admin=db.doc('users/test-admin');
  const booth=db.doc('info/booths/items/test-venue');
  await Promise.all([
    user.set({name:'Member',role:'member',status:'active',balance:0}),
    shop.set({role:'settlement',systemMerchant:true,status:'active',balance:0}),
    admin.set({role:'admin1',status:'active',balance:0}),
    booth.set({merchantUid:shop.id,name:'Booth',products:[{name:'Item',price:10}],acceptIssuedQr:false})
  ]);
  const adjustment={uid:user.id,amount:100,memo:'test',operationId:randomUUID()};
  const [one,two]=await Promise.all([1,2].map(()=>run(adjustUserBalance,admin.id,adjustment)));
  assert.equal(one.transactionId,two.transactionId);
  await assert.rejects(run(adjustUserBalance,admin.id,{...adjustment,amount:99}),{code:'failed-precondition'});
  assert.equal((await user.get()).get('balance'),100);
  const expired=db.doc('bank/topup/topUpOrders/expired-test');
  await expired.set({version:2,uid:user.id,status:'pending',transferAmount:10,expiresAt:Timestamp.fromMillis(1)});
  for (let i=0;i<2;i++) assert.equal((await run(confirmTopUpOrderV2,admin.id,{orderId:expired.id,confirmedAmount:10})).state,'expired_unpaid');
  assert.equal((await user.get()).get('balance'),100);
  assert.equal((await expired.get()).get('status'),'expired');
  const qr=db.doc('bank/checkout/orders/issued-qr-order');
  await qr.set({status:'pending',shopUid:shop.id,festivalBoothId:booth.id,productName:'Item',amount:10,expiresAt:Timestamp.fromMillis(Date.now()+150000)});
  const pay=()=>run(processOrderPayment,user.id,{orderId:qr.id});
  await booth.update({breakActive:true});
  await assert.rejects(pay(),{code:'failed-precondition'});
  await booth.update({breakActive:false,products:[{name:'Item',price:10,soldOut:true}]});
  await assert.rejects(pay(),{code:'failed-precondition'});
  await booth.update({acceptIssuedQr:true});
  await assert.rejects(pay(),{code:'failed-precondition'});
  await booth.update({products:[{name:'Item',price:10}]});
  await pay();
  const row=db.doc('reservation/'+booth.id).collection('tickets').doc((await qr.get()).get('waitRowId'));
  await user.update({balance:0});
  const withdraw=()=>run(deleteOwnProfile,user.id);
  const booking=council.doc('reservation/council/tickets/council-test');
  await booking.set({customerUid:user.id,currentStatus:'payment_pending'});
  await assert.rejects(withdraw(),e=>e.code==='failed-precondition' && e.details.balance===10);
  assert.equal((await user.get()).get('balance'),10);
  assert.equal((await row.get()).get('status'),'cancelled');
  assert.equal((await booking.get()).get('currentStatus'),'cancelled');
  await assert.rejects(run(deleteOwnProfile,user.id,{forfeitBalance:true,confirmedBalance:9}),{code:'failed-precondition'});
  await row.update({status:'picked_up'});
  const device=db.doc('reservation/_alerts/waitPushDevices/member-device');
  await device.set({uid:user.id});
  const prefs=db.doc('reservation/_alerts/waitAlertSettings/'+user.id);
  await prefs.set({enabled:true});
  // Repeated deliveries, including a lost acknowledgement, must not send twice.
  const job=db.doc('reservation/_alerts/waitAlertProgress/test-ticket/waitDeliveries/status-picked_up');
  await job.set({uid:user.id,boothId:booth.id,rowId:row.id,status:'picked_up'});
  const event={params:{ticket:'test-ticket',id:job.id},data:await job.get()};
  let sends=0;
  const original=webpush.sendNotification;
  try {
    webpush.sendNotification=async()=>{sends++;if(sends===1) throw new Error('connection lost');};
    await assert.rejects(sendWaitPush.run(event));
    await sendWaitPush.run(event);
    await sendWaitPush.run(event);
    assert.equal(sends,2);
  } finally {webpush.sendNotification=original;}
  await run(deleteOwnProfile,user.id,{forfeitBalance:true,confirmedBalance:10});
  for(const ref of [user,device,prefs]) assert.equal((await ref.get()).exists,false);
});

test('manual top-ups use the current operator grade and the lower site ceiling',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), site=db.doc('info/site'), before=await site.get();
  const actor=db.collection('users').doc(), member=db.collection('users').doc();
  t.after(()=>before.exists?site.set(before.data()):site.delete());
  await site.set({systemOpen:true,topupEnabled:true,maxTopupAmount:100000});
  await member.set({status:'active',role:'member',balance:0});
  const credit=amount=>run(adjustUserBalance,actor.id,{uid:member.id,amount,operationId:randomUUID()});
  let total=0;
  for(const [role,limit] of [['admin1',50000],['admin2',40000],['admin3',40000]]){
    await actor.set({role,status:'active'});
    if(role !== 'admin1'){
      await assert.rejects(credit(1),{code:'permission-denied'});
      continue;
    }
    await credit(limit);
    await assert.rejects(credit(limit+1),{code:'failed-precondition',message:/수동 충전/});
    total+=limit;
    assert.equal((await member.get()).get('balance'),total);
  }
  await actor.set({role:'admin1',status:'active'});
  await site.update({maxTopupAmount:30000});
  await assert.rejects(credit(30001),{code:'failed-precondition'});
});

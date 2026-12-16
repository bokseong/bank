import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk} from '../bank/index.js';
import {refundQueueRef,retryRefunds} from '../bank/refund-queue.js';

assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
const db=getFirestore();
const boothId='queue-test',merchant='queue-merchant',actorUid='queue-staff';
const profile=uid=>db.doc('users/'+uid);
const approve=saleId=>festivalDesk.run({auth:{uid:actorUid,token:{email_verified:true}},
  data:{action:'refund',boothId,saleId}});

test('recover interrupted approvals once, recheck role, reject expired jobs and isolate invalid sales',async()=>{
  await db.doc('info/site').set({refundEnabled:true},{merge:true});
  await profile(actorUid).set({uid:actorUid,role:'admin1',status:'active'});
  await profile(merchant).set({uid:merchant,balance:200});
  await db.doc('info/booths/items/'+boothId).set({merchantUid:merchant,name:'Test'});
  async function seed(id,change={}) {
    const payer='buyer-'+id;
    await profile(payer).set({uid:payer,status:'active',balance:0});
    await db.doc('bank/ledger/transactions/'+id).set({type:'payment',payerUid:payer,boothUid:merchant,amount:100});
    await refundQueueRef(db,id).create({actorUid,role:'admin1',boothId,merchant,payer,amount:100,
      nonce:id,createdAt:Date.now(),attempt:0,due:0,...change});
  }
  await seed('rq-1');
  await seed('rq-2',{createdAt:Date.now()-700000});
  await seed('rq-3',{amount:1});
  assert.equal((await approve('rq-1')).status,'queued');
  await Promise.all([retryRefunds(db,0),retryRefunds(db,0)]);
  assert.equal((await approve('rq-1')).status,'already_refunded');
  assert.equal((await profile('buyer-rq-1').get()).get('balance'),100);
  await seed('rq-4');
  await profile(actorUid).update({role:'admin3'});
  await retryRefunds(db,0);
  for(const id of ['rq-2','rq-3','rq-4']) {
    assert.equal((await profile('buyer-'+id).get()).get('balance'),0);
    assert.equal((await refundQueueRef(db,id).get()).exists,false);
  }
  await profile(actorUid).update({role:'admin1'});
  await seed('rq-5');
  await seed('rq-6');
  await retryRefunds(db,0);
  assert.equal((await profile(merchant).get()).get('balance'),0);
  const buyers=await db.getAll(profile('buyer-rq-5'),profile('buyer-rq-6'));
  assert.equal(buyers.reduce((n,b)=>n+b.get('balance'),0),100);
});

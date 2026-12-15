import test from 'node:test';
import assert from 'node:assert/strict';
import '../bank/index.js';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk} from '../bank/festival-desk.js';

test('기존 상점 연결은 잔액을 한 번만 집계하고 과거 결제를 원래 계정에서 환불한다', async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore();
  const put=(path,data)=>db.doc(path).set(data);
  const run=(uid,action,boothId,extra={})=>festivalDesk.run({auth:{uid,token:{email_verified:true,auth_time:1}},data:{action,boothId,...extra}});
  await Promise.all([
    put('users/link-admin',{role:'admin1',status:'active'}),
    put('users/link-rep',{role:'booth_rep',status:'active',boothSession:{boothId:'link-a',authTime:1}}),
    put('users/link-old',{role:'shop',status:'active',balance:300}),
    put('users/link-payer',{role:'member',status:'active',balance:5}),
    put('users/link-new',{role:'settlement',systemMerchant:true,balance:10}),
    put('info/booths/items/link-a',{name:'A',merchantUid:'link-new',managerUids:['link-rep']}),
    put('info/booths/items/link-b',{name:'B'}),
    put('bank/ledger/transactions/link-sale',{createdAt:new Date(),type:'payment',amount:100,boothUid:'link-old',payerUid:'link-payer'})
  ]);
  const link=(actor,booth)=>run(actor,'linkMerchant',booth,{uid:'link-old'});
  await assert.rejects(link('link-rep','link-a'),{code:'permission-denied'});
  await Promise.all([link('link-admin','link-a'),link('link-admin','link-a')]);
  await assert.rejects(link('link-admin','link-b'),{code:'permission-denied'});
  const sales=await run('link-rep','sales','link-a');
  assert.equal(sales.balance,310);
  assert.equal(sales.rows[0].id,'link-sale');
  await Promise.all([1,2].map(()=>run('link-rep','refund','link-a',{saleId:'link-sale'})));
  assert.equal((await db.doc('users/link-old').get()).get('balance'),200);
  assert.equal((await db.doc('users/link-payer').get()).get('balance'),105);
  assert.equal((await db.doc('users/link-new').get()).get('balance'),10);
});

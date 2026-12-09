import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk} from '../festival-desk.js';
import {processOrderPayment,saveFestivalBooth} from '../index.js';
import {readProfile} from '../profile-path.js';

test('booth booking snapshots the representative catalog and settles exactly once', async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const booth = db.collection('info/booths/items').doc();
  const buyer = db.collection('users').doc(), rep = db.collection('users').doc();
  const products = [{name:'체험',price:80},{name:'안내',price:0}];
  await Promise.all([
    booth.set({name:'동아리',floor:1,roomId:'training',managerUids:[rep.id],visible:true,products}),
    buyer.set({name:'학생',role:'member',status:'active',balance:100}),
    rep.set({name:'대표',role:'booth_rep',status:'active',boothSession:{boothId:booth.id,authTime:1}})
  ]);
  const call = (fn,uid,data)=>fn.run({auth:{uid,token:{auth_time:1}},data});
  const reserve = {action:'reserve',boothId:booth.id,operationId:'purchase',items:[{index:0,name:'체험',price:80,quantity:2},{index:1,name:'안내',price:0,quantity:1}]};
  const booking = await call(festivalDesk,buyer.id,reserve);
  assert.deepEqual(await call(festivalDesk,buyer.id,reserve),booking);
  const own = () => call(festivalDesk,buyer.id,{action:'own'});
  assert.ok((await own()).rows.some(row=>row.id === booking.orderId && row.status === 'payment_pending'));
  const tickets = db.collection('reservation/'+booth.id+'/tickets');
  assert.equal((await tickets.get()).size,0);
  const updated = {id:booth.id,name:'동아리',products:[{name:'새 체험',price:120}]};
  await assert.rejects(call(saveFestivalBooth,buyer.id,updated),{code:'permission-denied'});
  await call(saveFestivalBooth,rep.id,updated);
  assert.equal((await call(festivalDesk,buyer.id,{action:'catalog',boothId:booth.id})).menus[0].price,120);
  const pay = ()=>call(processOrderPayment,buyer.id,{orderId:booking.orderId});
  await assert.rejects(pay,{code:'failed-precondition'});
  assert.equal((await tickets.get()).size,0);
  await buyer.update({balance:500});
  const receipts = await Promise.all([pay(),pay()]);
  assert.equal(receipts[0].transactionId,receipts[1].transactionId);
  assert.equal((await tickets.get()).size,1);
  assert.equal((await buyer.get()).get('balance'),340);
  assert.equal((await readProfile(db,booking.shopId)).get('balance'),160);
  const row = tickets.doc(booking.orderId);
  assert.deepEqual((await row.get()).get('items')[0],{name:'체험',price:80,quantity:2});
  const handle = next=>call(festivalDesk,rep.id,{action:'advance',boothId:booth.id,rowId:row.id,next});
  await handle('held');
  await handle('no_show');
  await handle('picked_up');
  assert.equal((await row.get()).get('status'),'picked_up');
  await assert.rejects(call(festivalDesk,rep.id,{action:'refund',boothId:booth.id,saleId:receipts[0].transactionId}),{code:'failed-precondition'});
  const second = db.collection('users').doc();
  await second.set({role:'member',status:'active',name:'테스트',balance:500});
  const pending = await call(festivalDesk,second.id,{...reserve,items:[{index:0,name:'새 체험',price:120,quantity:1}]});
  await assert.rejects(call(processOrderPayment,buyer.id,{orderId:pending.orderId}),{code:'permission-denied'});
  await call(festivalDesk,second.id,{action:'cancelPending',boothId:booth.id,rowId:pending.orderId});
  await assert.rejects(call(processOrderPayment,second.id,{orderId:pending.orderId}),{code:'failed-precondition'});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import {archiveTicket} from '../bank/ticket-archive.js';
import { processOrderPayment, createPaymentReversalRequest } from '../bank/index.js';
import { festivalDesk } from '../bank/festival-desk.js';
import { activeLine } from '../bank/booth-wait.js';

test('booth refunds remove only the last onsite entitlement from the active queue', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const booth = db.doc('info/booths/items/refund-test');
  const payer = db.doc('users/refund-payer'), shop = db.doc('users/booth-2113');
  const rep = db.doc('users/refund-rep');
  await Promise.all([
    booth.set({name:'Test',floor:2,roomId:'c1-3', merchantUid:shop.id, managerUids:[rep.id], products:[{name:'free',price:0}],visible:true}),
    payer.set({name:'Test', role:'member', status:'active', balance:1000}),
    shop.set({role:'settlement',systemMerchant:true,settlementBoothId:booth.id, status:'active', balance:0}),
    rep.set({role:'booth_rep', status:'active', boothSession:{boothId:booth.id,authTime:1}})
  ]);
  const run = (fn, uid, data) => fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});
  const reserve = operationId => run(festivalDesk,payer.id,{action:'reserve',boothId:booth.id,operationId,items:[{index:0,name:'free',price:0,quantity:1}]});
  const refund = saleId => run(festivalDesk,rep.id,{action:'refund',boothId:booth.id,saleId});
  const line = () => activeLine(db,booth.id);
  const ticketId=async id=>(await db.doc('bank/checkout/orders/'+id).get()).get('waitRowId');
  async function pay(orderId) {
    const ref = db.collection('bank/checkout/orders').doc(orderId);
    await ref.set({festivalBoothId:booth.id, shopUid:shop.id, amount:100, status:'pending',
      expiresAt:Timestamp.fromMillis(Date.now()+60000)});
    return (await run(processOrderPayment,payer.id,{orderId})).transactionId;
  }
  for (const legacy of [false,true]) {
    const first = 'first-order-'+legacy, second = 'second-order-'+legacy;
    const a = await pay(first), b = await pay(second);
    const row = db.doc('reservation/'+booth.id).collection('tickets').doc(await ticketId(first));
    if (legacy) {
      await row.update({paymentCount:FieldValue.delete()});
      await Promise.all([first,second].map(id=>db.doc('bank/checkout/orders/'+id).update({waitRowId:FieldValue.delete()})));
    }
    await Promise.all([refund(a),refund(a)]);
    assert.equal((await row.get()).get('paymentCount'),1);
    assert.equal((await line()).length,1);
    await refund(b);
    assert.equal((await row.get()).get('status'),'cancelled');
    assert.deepEqual(await line(),[]);
    assert.equal((await payer.get()).get('balance'),1000);
    assert.equal((await shop.get()).get('balance'),0);
  }
  const sale = await pay('order-before-online');
  const booking = await reserve('online-after-payment');
  await run(processOrderPayment,payer.id,{orderId:booking.orderId});
  await refund(sale);
  assert.equal((await line()).length,1);
  const [free] = await line();
  await db.doc('reservation/'+booth.id).collection('tickets').doc(free.id).update({status:'picked_up'});
  const collected = await pay('collected-order');
  const collectedRow = db.doc('reservation/'+booth.id).collection('tickets').doc(await ticketId('collected-order'));
  await collectedRow.update({status:'picked_up'});
  const afterPickup = (await payer.get()).get('balance');
  for (const archived of [false,true]) {
    if (archived) await archiveTicket(await collectedRow.get(),Date.now()+660000);
    assert.equal((await collectedRow.get()).exists,!archived);
    await assert.rejects(refund(collected),{code:'failed-precondition'});
    await assert.rejects(run(createPaymentReversalRequest,payer.id,{transactionId:collected,kind:'refund'}),{code:'failed-precondition'});
    assert.equal((await payer.get()).get('balance'),afterPickup);
  }
  const timely=await pay('timely-qr-order');
  const moveTimely=async next=>run(festivalDesk,rep.id,{action:'advance',boothId:booth.id,rowId:await ticketId('timely-qr-order'),next});
  await moveTimely('ready');
  await moveTimely('picked_up');
  const timelySale=db.doc('bank/ledger/transactions/'+timely);
  await timelySale.update({pickupAt:Timestamp.fromMillis(Date.now()-540000)});
  await run(createPaymentReversalRequest,payer.id,{transactionId:timely,kind:'refund'});
  const timelyJob=db.doc('bank/ledger/cancellationRequests/'+timely);
  assert.equal((await timelyJob.get()).get('status'),'awaiting_consent');
  const now=Date.now();
  await timelySale.update({pickupAt:Timestamp.fromMillis(now-660000)});
  await timelyJob.update({createdAt:Timestamp.fromMillis(now-120000)});
  await refund(timely);
  assert.equal((await timelyJob.get()).get('status'),'approved');
  assert.equal((await payer.get()).get('balance'),afterPickup);
  const deadlineSale=await pay('deadline-qr-order');
  const moveDeadline=async next=>run(festivalDesk,rep.id,{action:'advance',boothId:booth.id,rowId:await ticketId('deadline-qr-order'),next});
  await moveDeadline('ready');
  await moveDeadline('picked_up');
  const original=db.doc('bank/ledger/transactions/'+deadlineSale);
  assert.ok((await original.get()).get('pickupAt'));
  await original.update({pickupAt:Timestamp.fromMillis(Date.now()-600000)});
  await assert.rejects(refund(deadlineSale),{code:'failed-precondition'});
  await assert.rejects(run(createPaymentReversalRequest,payer.id,{transactionId:deadlineSale,kind:'refund'}),{code:'failed-precondition'});
  for (const next of ['held','no_show']) {
    const orderId = 'onsite-' + next;
    const before = (await payer.get()).get('balance');
    const saleId = await pay(orderId);
    const rowId = await ticketId(orderId);
    const move = status => run(festivalDesk,rep.id,{action:'advance',boothId:booth.id,rowId,next:status});
    await move(next);
    assert.equal((await payer.get()).get('balance'),before - 100);
    assert.deepEqual(await line(),[]);
    if (next === 'no_show') {
      await assert.rejects(refund(saleId),{code:'failed-precondition'});
      assert.equal((await payer.get()).get('balance'),before-100);
      assert.equal((await db.doc('reservation/'+booth.id+'/tickets/'+rowId).get()).get('status'),'no_show');
      continue;
    }
    await refund(saleId);
    assert.equal((await payer.get()).get('balance'),before);
    assert.equal((await db.doc('reservation/'+booth.id+'/tickets/'+rowId).get()).get('status'),'cancelled');
    await assert.rejects(move('picked_up'),{code:'failed-precondition'});
  }
});

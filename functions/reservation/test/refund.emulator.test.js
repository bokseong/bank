import {festivalDesk} from '../../bank/festival-desk.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import { createRequire } from 'node:module';
import { getDatabase } from 'firebase-admin/database';
import { requestReservationRefund, completeCouncilRefund } from '../../bank/index.js';
import { authorizeBankRefund, staffAction, undoReservationEvent } from '../index.js';

// Trigger snapshots must use the same Firestore SDK instance as the bank transaction.
const { getFirestore } = createRequire(new URL('../../bank/index.js', import.meta.url))('firebase-admin/firestore');

test('reservation refund endpoint gates cancellation on kitchen state and signature', async t => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  t.after(() => getDatabase().goOffline());
  const db = getFirestore();
  const app = express();
  app.post('/', express.json({verify(req, res, buf) { req.rawBody = buf; }}), authorizeBankRefund);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  // Drive the real signed callback locally. Never send payment data to a deployed function.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).endsWith('/authorizeBankRefund')
    ? realFetch(url, init) : realFetch(input, init);
  t.after(() => { globalThis.fetch = realFetch; });
  const call = (fn, uid, data) => fn.run({auth:{uid,token:{email_verified:true,}},data});
  const buyer = 'refund-owner', shop = 'reservation-system';
  const ledger = db.collection('bank/ledger/transactions');
  const jobs = db.collection('bank/ledger/cancellationRequests');
  await Promise.all([
    db.doc('users/'+buyer).set({status:'active',role:'member',balance:0}),
    db.doc('users/'+shop).set({status:'active',role:'settlement',balance:1000,systemMerchant:true}),
    db.doc('users/refund-admin').set({status:'active',role:'admin1'}),
    db.doc('info/site').set({refundEnabled:true})
  ]);
  const balance = async uid => (await db.doc('users/'+uid).get()).get('balance');
  for (const kind of ['online', 'onsite', 'expired', 'picked_up', 'archived']) {
    const sale = ledger.doc(), ticket = db.collection('reservation/council/tickets').doc();
    await sale.set({type:'reservation_payment',reservationId:ticket.id,payerUid:buyer,
      boothUid:shop,boothName:'학생회',amount:250,participantUids:[buyer,shop]});
    await ticket.set({customerUid:buyer,menuPrice:250,currentStatus:'waiting',queueOrder:-1,
      paymentMethod:kind==='onsite'?'onsite':'points',paymentStatus:'paid',paymentTransactionId:sale.id});
    const refund = () => call(requestReservationRefund,buyer,{transactionId:sale.id});
    const approve=()=>call(festivalDesk,'refund-admin',{boothId:'council',action:'refund',saleId:sale.id});
    const pickup = () => call(staffAction,'refund-admin',{reservationId:ticket.id,action:'pickup',operationId:randomUUID()});
    const before = await balance(buyer);
    if (kind === 'online') {
      await call(staffAction,'refund-admin',{reservationId:ticket.id,action:'no_show',operationId:randomUUID()});
      assert.equal((await sale.get()).get('reservationStatus'),'no_show');
      await assert.rejects(refund(),{code:'failed-precondition'});
      assert.equal(await balance(buyer),before);
      await call(undoReservationEvent,'refund-admin',{eventId:(await ticket.get()).get('lastEventId'),operationId:randomUUID()});
      assert.equal((await sale.get()).get('reservationStatus'),undefined);
    }
    if (['picked_up','expired','archived'].includes(kind)) {
      await pickup();
      assert.equal((await sale.get()).get('reservationStatus'),'picked_up');
      assert.ok((await sale.get()).get('pickupAt').toMillis()>0);
      if(kind==='archived') await ticket.delete();
      if(kind==='expired') {
        await sale.update({pickupAt:new Date(Date.now()-600000)});
        assert.equal((await refund()).status,'declined');
        await ticket.delete();
        assert.equal((await refund()).status,'declined');
        assert.equal((await jobs.doc(sale.id).get()).exists,false);
        assert.equal(await balance(buyer),before);
      } else {
        for (const result of await Promise.all([refund(),refund()])) assert.equal(result.status,'awaiting_consent');
        assert.equal(await balance(buyer),before);
        const now=Date.now();
        await sale.update({pickupAt:new Date(now-660000)});
        await jobs.doc(sale.id).update({createdAt:new Date(now-120000)}); // 9 min after pickup
        assert.deepEqual((await Promise.all([approve(),approve()])).map(x=>x.status).sort(),['already_refunded','refunded']);
        assert.equal(await balance(buyer),before+250);
        assert.equal((await ledger.where('originalTransactionId','==',sale.id).get()).size,1);
        if(kind==='picked_up') assert.equal((await ticket.get()).get('currentStatus'),'picked_up');
        await ticket.delete();
      }
      continue;
    }
    assert.equal((await refund()).status,'awaiting_consent');
    const pending=await jobs.doc(sale.id).get();
    assert.ok((await call(festivalDesk,'refund-admin',{boothId:'council',action:'refundInbox'})).rows.some(r=>r.id===sale.id));
    await assert.rejects(call(festivalDesk,buyer,{boothId:'council',action:'refund',saleId:sale.id}),{code:'permission-denied'});
    await assert.rejects(pickup(),{code:'failed-precondition'});
    assert.equal((await approve()).status,'processing');
    await assert.rejects(pickup(),{code:'failed-precondition'});
    const job = await jobs.doc(sale.id).get();
    await Promise.all([completeCouncilRefund.run({data:{before:pending,after:job}}), refund()]);
    assert.equal((await refund()).status,'approved');
    assert.equal((await ticket.get()).get('currentStatus'),'cancelled');
    assert.equal(await balance(buyer),before+250);
    assert.equal((await ledger.where('originalTransactionId','==',sale.id).get()).size,1);
    await ticket.delete();
  }
  for (const [id, status, started, expected] of [
    ['waitingOrder','waiting',null,'approved'], ['cookingOrder','preparing',1,'declined'],
    ['heldOrder','held',1,'declined'], ['pickupOrder','picked_up',1,'declined'],
    ['undoneOrder','waiting',null,'declined'], ['archivedOrder','picked_up',1,'declined'],
  ]) {
    const originalPaymentId = 'payment_' + id;
    const ref = db.collection('reservation/council/tickets').doc(id);
    await ref.set({currentStatus:status, cookingStartedAt:started, menuPrice:250,
      paymentStatus:'paid', paymentTransactionId:originalPaymentId, queueOrder:1});
    if (id === 'undoneOrder') await db.collection('reservation/council/reservationEvents').add({reservationId:id,type:'cooking_start'});
    if (id === 'archivedOrder') {
      await getDatabase().ref('archivedPayments/' + originalPaymentId).set(id);
      await ref.delete();
    }
    const body = JSON.stringify({purpose:'refund',reservationId:id,originalPaymentId,amount:250});
    const send = (secret) => {
      const time = String(Date.now());
      return fetch(url,{method:'POST',body,headers:{'content-type':'application/json','x-reservation-timestamp':time,
        'x-reservation-signature':createHmac('sha256',secret).update(time+'.'+body).digest('hex')}});
    };
    assert.equal((await send('wrong')).status,403);
    for (let retry=0;retry<2;retry++) assert.deepEqual(await (await send(process.env.RESERVATION_PAYMENT_SHARED_SECRET)).json(),{decision:expected,originalPaymentId});
    assert.equal((await ref.get()).get('currentStatus'),id === 'archivedOrder' ? undefined : expected==='approved'?'cancelled':status);
    await ref.delete();
  }
});

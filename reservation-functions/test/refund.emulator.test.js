import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { getFirestore } from 'firebase-admin/firestore';
import { getDatabase } from 'firebase-admin/database';
import { authorizeBankRefund } from '../index.js';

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

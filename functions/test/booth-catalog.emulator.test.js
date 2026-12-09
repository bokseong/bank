import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {saveFestivalBooth, festivalDesk} from '../index.js';

test('saved booth products supply the catalog and QR order price', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const id = 'catalog-test';
  const auth = {uid:'catalog-rep',token:{auth_time:1}};
  await db.doc('users/'+auth.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:id,authTime:1}});
  await db.doc('festivalBooths/'+id).set({managerUids:[auth.uid]});
  const product = {name:'음료',price:1200,description:'주스'};
  await saveFestivalBooth.run({auth,data:{id,name:'카페',products:[product]}});
  const desk = (action,fields={}) => festivalDesk.run({auth,data:{action,boothId:id,...fields}});
  assert.deepEqual((await desk('products')).products,[{...product,soldOut:false}]);
  const {orderId} = await desk('order',{index:0,name:product.name});
  const order = (await db.doc('orders/'+orderId).get()).data();
  assert.equal(order.productName,product.name);
  assert.equal(order.amount,1200);
});

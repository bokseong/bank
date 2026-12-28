import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {saveFestivalBooth, setFestivalBoothManager, listFestivalBooths, listManagedFestivalBooths, festivalDesk, processOrderPayment} from '../bank/index.js';

test('saved booth products supply the catalog and QR order price', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const id = 'catalog-test';
  const auth = {uid:'catalog-rep',token:{email_verified:true,auth_time:1}};
  await db.doc('users/'+auth.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:id,authTime:1}});
  await db.doc('info/booths/items/'+id).set({managerUids:[auth.uid],floor:2,roomId:'c1-1'});
  const product = {name:'음료',price:1200,description:'주스'};
  await db.doc('info/site').set({systemOpen:true,paymentsEnabled:true,qrExpirySeconds:60});
  await saveFestivalBooth.run({auth,data:{id,name:'카페',products:[product]}});
  const desk = (action,fields={}) => festivalDesk.run({auth,data:{action,boothId:id,...fields}});
  const catalog = (await desk('products')).products;
  assert.ok(catalog[0].productId);
  assert.deepEqual(catalog,[{...product,productId:catalog[0].productId,soldOut:false}]);
  const {orderId,expiresAt} = await desk('order',{index:0,name:product.name});
  assert.ok(expiresAt >= Date.now()+58000 && expiresAt <= Date.now()+60000);
  const order = (await db.doc('bank/checkout/orders/'+orderId).get()).data();
  assert.equal(order.productName,product.name);
  assert.equal(order.amount,1200);
  const snack = {name:'과자',price:500,description:''};
  await saveFestivalBooth.run({auth,data:{id,name:'카페',products:[product,snack],acceptIssuedQr:false}});
  const items = [product,snack].map((p,index)=>({index,name:p.name,price:p.price,quantity:index+2}));
  const first = await desk('order',{items});
  const second = await desk('order',{items});
  assert.notEqual(first.orderId,second.orderId);
  const payer = db.doc('users/cart-payer');
  await payer.set({name:'Test',role:'member',status:'active',balance:5000});
  const pay = () => processOrderPayment.run({auth:{uid:payer.id,token:{email_verified:true,}},data:{orderId:first.orderId}});
  await desk('stock',{index:1,name:snack.name,soldOut:true});
  await assert.rejects(pay,{code:'failed-precondition'});
  await desk('stock',{index:1,name:snack.name,soldOut:false});
  const results = await Promise.all([pay(),pay()]);
  assert.equal(results[0].transactionId,results[1].transactionId);
  assert.equal((await payer.get()).get('balance'),1100);
  assert.equal((await db.doc('users/booth-2111').get()).get('balance'),3900);
  assert.equal((await db.collection('reservation/'+id+'/tickets').get()).size,1);
  const admin = {uid:'catalog-admin',token:{email_verified:true,}};
  await db.doc('users/'+admin.uid).set({role:'admin1',status:'active'});
  const move = roomId => saveFestivalBooth.run({auth:admin,data:{id,name:'카페',products:[product,snack],roomId,floor:1}});
  await move('club1');
  assert.equal((await db.doc('users/booth-131').get()).get('balance'),3900);
  assert.equal((await db.doc('users/booth-2111').get()).exists,false);
  await db.doc('users/booth-132').set({role:'settlement',balance:40});
  await assert.rejects(move('club2'),{code:'already-exists'});
  await desk('refund',{saleId:results[0].transactionId});
  assert.equal((await db.doc('users/booth-131').get()).get('balance'),0);
  assert.equal((await payer.get()).get('balance'),5000);

});

test('room codes follow the portrait map from west to east within each building and floor', async () => {
  const {readFile} = await import('node:fs/promises');
  const {boothProfileId} = await import('../bank/booth-settlement.js');
  const read = path => readFile(new URL(path,import.meta.url),'utf8').then(JSON.parse);
  const rooms = await read('../../frontend/public/festival/maps/rooms.json');
  const {floors} = await read('../../scripts/assets/festival-map-plan.json');
  const seen = new Set();
  for (const [floor, shapes] of Object.entries(floors)) {
    for (const building of shapes.filter(s => s.t === 'building')) {
      const wing = {'본관동':1,'후관동':2,'복성관':3}[building.text];
      const spaces = rooms.filter(room => {
        const x = room.x + room.w/2, y = room.y + room.h/2;
        return room.id !== 'gym' && room.floor === Number(floor) && x >= building.x && x <= building.x + building.w &&
          y >= building.y && y <= building.y + building.h;
      }).sort((a,b) => (a.x+a.w/2)-(b.x+b.w/2) || b.y-a.y);
      let ordinal = 0;
      for (const room of spaces) {
        const suffix = room.kind === 'class' ? room.id.slice(1).replace('-','') : String(ordinal++);
        const id = boothProfileId({floor:room.floor,roomId:room.id});
        assert.equal(id,'booth-'+floor+wing+suffix);
        assert.ok(!seen.has(id));
        seen.add(id);
      }
      assert.ok(ordinal <= 10);
    }
  }
  const garden = rooms.find(room => room.floor === 1 && room.id === 'garden');
  assert.equal(garden?.name,'가온 중앙 정원');
  const gardenCode = boothProfileId({floor:garden.floor,roomId:garden.id});
  assert.equal(gardenCode,'booth-140');
  assert.ok(!seen.has(gardenCode));
  seen.add(gardenCode);
  const gym = rooms.filter(room => room.id === 'gym');
  assert.deepEqual(gym.map(room => [room.floor,room.name]),[[3,'체육관']]);
  assert.equal(seen.size+gym.length,rooms.length);
});

test('new booths use the settlement ID and old booth references remain assignable', async () => {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore();
  const booths=db.collection('info/booths/items');
  const admin={uid:'booth-id-admin',token:{email_verified:true,auth_time:1}};
  const rep={uid:'booth-id-rep',token:{email_verified:true,auth_time:1}};
  await db.doc('users/'+admin.uid).set({role:'admin1',status:'active'});
  await db.doc('users/'+rep.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:'booth-110',authTime:1}});
  const place={roomId:'nurse',floor:1,name:'보건실'};
  const create=overrides=>saveFestivalBooth.run({auth:admin,data:{...place,products:[],...overrides}});
  await assert.rejects(create({id:'custom-booth'}),{code:'invalid-argument'});
  assert.equal((await create()).boothId,'booth-110');
  await assert.rejects(create(),{code:'already-exists'});
  const assign=(location,boothId)=>setFestivalBoothManager.run({auth:admin,data:{uid:rep.uid,assigned:true,location,boothId}});
  assert.equal((await assign(place)).boothId,'booth-110');
  assert.equal((await saveFestivalBooth.run({auth:rep,data:{id:'booth-110',...place,roomId:'av',products:[]}})).boothId,'booth-110');
  assert.equal((await booths.doc('booth-110').get()).get('roomId'),'nurse');
  await assert.rejects(create({id:'booth-110',roomId:'av'}),{code:'failed-precondition'});
  const special={roomId:'av',floor:1,name:'시청각실'};
  const assigned=await assign(special,'room-1-av');
  assert.equal(assigned.boothId,'booth-120');
  assert.equal((await booths.doc('room-1-av').get()).exists,false);
  const legacy={roomId:'steam',floor:1,name:'특별실'};
  await booths.doc('legacy-special').set(legacy);
  assert.equal((await assign(legacy)).boothId,'legacy-special');
  await assert.rejects(create(legacy),{code:'already-exists'});
  await booths.doc('legacy-special').update({category:'게임',visible:true});
  const expected=['체험','먹거리','기타'];
  await assert.rejects(listFestivalBooths.run({}), {code:"unauthenticated"});
  await assert.rejects(listFestivalBooths.run({auth:{...admin,token:{email_verified:false}}}), {code:"permission-denied"});
  await assert.rejects(listFestivalBooths.run({auth:{...admin,uid:"no-profile"}}), {code:"permission-denied"});
  for (const result of [await listFestivalBooths.run({auth:admin}),await listManagedFestivalBooths.run({auth:admin})]) {
    assert.deepEqual(result.categories,expected);
    assert.equal(result.booths.find(booth=>booth.id==='legacy-special').category,'체험');
  }
  await create({...legacy,id:'legacy-special',category:'체험',visible:true});
  assert.equal((await booths.doc('legacy-special').get()).get('category'),'게임');
  await assert.rejects(create({...legacy,id:'legacy-special',category:'기부'}),{code:'invalid-argument'});
});

test('only admin1 can delete an unchanged unused booth and detach its managers', async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), id='booth-130', uid='delete-rep';
  const auth={uid:'delete-admin',token:{email_verified:true,auth_time:1}};
  const ref=db.doc('info/booths/items/'+id), rep=db.doc('users/'+uid);
  await db.doc('users/'+auth.uid).set({role:'admin1',status:'active'});
  await db.doc('users/delete-second').set({role:'admin2',status:'active'});
  await rep.set({role:'booth_rep',status:'active',boothSession:{boothId:id},boothChallenge:{boothId:'other'}});
  await ref.set({name:'테스트',managerUids:[uid],products:[]});
  const version=async()=> (await listManagedFestivalBooths.run({auth})).booths.find(b=>b.id===id).deleteVersion;
  const data={action:'delete',id,version:await version()};
  const remove=()=>saveFestivalBooth.run({auth,data});
  await assert.rejects(saveFestivalBooth.run({auth:{...auth,uid:'delete-second'},data}),{code:'permission-denied'});
  await assert.rejects(saveFestivalBooth.run({auth,data:{...data,id:'council-photo'}}),{code:'failed-precondition'});
  await ref.update({name:'변경'});
  await assert.rejects(remove(),{code:'failed-precondition',details:{reason:'booth_changed'}});
  data.version=await version();
  for (const [path,fields] of [
    ['reservation/'+id+'/tickets/test',{status:'waiting'}],
    ['bank/ledger/transactions/delete-sale',{festivalBoothId:id,amount:0}],
    ['bank/checkout/orders/delete-order',{festivalBoothId:id,status:'pending',expiresAt:new Date(Date.now()+60000)}]
  ]) {
    const record=db.doc(path);
    await record.set(fields);
    await assert.rejects(remove(),{code:'failed-precondition'});
    assert.equal((await rep.get()).get('boothSession.boothId'),id);
    await record.delete();
  }
  await db.doc('bank/checkout/orders/cancelled-delete').set({festivalBoothId:id,source:'boothReservation',bookingUid:uid,status:'cancelled'});
  await remove();
  assert.equal((await ref.get()).exists,false);
  await assert.rejects(saveFestivalBooth.run({auth,data:{id,name:'이전 화면',roomId:'multi-bokseong',floor:1,products:[]}}),{code:'not-found'});
  assert.equal((await ref.get()).exists,false);
  const after=await rep.get();
  assert.equal(after.get('boothSession'),undefined);
  assert.equal(after.get('boothChallenge.boothId'),'other');
  assert.equal(after.get('role'),'booth_rep');
});

test('현장 전용 부스의 옵션 주문 재시도·취소·결제 확인', async () => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), id='qr-check-28',auth={uid:'rep-28',token:{email_verified:true,auth_time:1}};
  const booth=db.doc('info/booths/items/'+id),site=db.doc('info/site');
  await db.doc('users/'+auth.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:id,authTime:1}});
  await booth.set({managerUids:[auth.uid],floor:2,roomId:'c1-1'});
  await site.set({systemOpen:true,paymentsEnabled:true,qrExpirySeconds:60});
  const product={name:'Tea',price:1200,description:'',optionGroups:[{name:'Size',multi:false,required:false,options:[{name:'Small',extra:0},{name:'Large',extra:500}]}]};
  await saveFestivalBooth.run({auth,data:{id,name:'Cafe',products:[product,{name:'Plain',price:1200,description:''}],acceptIssuedQr:false}});
  const desk=(action,fields={})=>festivalDesk.run({auth,data:{action,boothId:id,...fields}});
  await booth.update({visible:true});
  const buyer={uid:'option-paid',token:{email_verified:true}};
  await db.doc('users/'+buyer.uid).set({role:'member',name:'buyer',status:'active',balance:5000});
  const ask=(action,data={})=>festivalDesk.run({auth:buyer,data:{action,boothId:id,...data}});
  assert.equal((await desk('onsiteQrSettings')).alertAhead,1);
  await assert.rejects(ask('setQueueSettings',{reservationEnabled:false,alertAhead:4}),{code:'permission-denied'});
  await assert.rejects(desk('setQueueSettings',{reservationEnabled:false,alertAhead:0}),{code:'invalid-argument'});
  await desk('setQueueSettings',{reservationEnabled:false,alertAhead:4});
  assert.equal((await desk('onsiteQrSettings')).alertAhead,4);
  assert.equal((await ask('catalog')).acceptingNow,false);
  const items=[{index:0,name:'Tea',price:1200,quantity:1,choices:[[1]]}];
  await assert.rejects(ask('reserve',{items,operationId:'not-allowed'}),{code:'failed-precondition'});
  const issue=operationId=>desk('order',{items,operationId});
  const [one,two]=await Promise.all([issue('one'),issue('one')]);
  assert.deepEqual(one,two);
  const pay=orderId=>processOrderPayment.run({auth:buyer,data:{orderId}});
  await desk('cancelOnsiteOrder',{orderId:one.orderId});
  await assert.rejects(pay(one.orderId));
  const next=await issue('two');
  await pay(next.orderId);
  await assert.rejects(desk('cancelOnsiteOrder',{orderId:next.orderId}),{code:'failed-precondition'});
  const status=await db.doc('bank/checkout/onsiteStatus/'+next.orderId).get();
  assert.equal(status.get('amount'),1700);
  assert.equal(status.get('status'),'paid');
  assert.ok(status.get('receipt'));
});

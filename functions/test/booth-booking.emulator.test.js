import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {festivalDesk} from '../bank/festival-desk.js';
import {createReservationCheckout,extendReservationPayment,processOrderPayment,saveFestivalBooth,setFestivalBoothManager,listManagedFestivalBooths,listFestivalBooths} from '../bank/index.js';
import {readProfile} from '../bank/profile-path.js';

test('photo in the garden and keyring in STEAM open after catalog setup',async(t)=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), users=db.collection('users');
  const admin=users.doc(), buyer=users.doc();
  await admin.set({role:'admin1',status:'active'});
  await buyer.set({role:'member',name:'회원',status:'active',balance:500});
  const call=(fn,actor,data)=>fn.run({auth:{uid:actor.id,token:{auth_time:1,email_verified:true}},data});
  for(const boothId of ['council-photo','council-keyring']){
    const booth=db.doc('info/booths/items/'+boothId);
    t.after(()=>booth.delete());
    const location={roomId:boothId==='council-photo'?'garden':'steam',floor:1};
    await booth.set({name:boothId,visible:true,products:[],...location});
    const reserve={action:'reserve',boothId,operationId:'first-booking',items:[{index:0,name:'체험',price:100,quantity:1}]};
    await assert.rejects(call(festivalDesk,buyer,reserve),/상품과 가격/);
    await call(saveFestivalBooth,admin,{id:boothId,name:boothId,visible:true,...location,products:[{name:'체험',price:100}]});
    const order=await call(festivalDesk,buyer,reserve);
    const receipt=await call(processOrderPayment,buyer,{orderId:order.orderId});
    assert.equal(receipt.reservationNo,boothId+'-0001');
    const sale=await db.doc('bank/ledger/transactions/'+receipt.transactionId).get();
    assert.equal(sale.get('reservationNo'),receipt.reservationNo);
    const sales=await call(festivalDesk,admin,{action:'sales',boothId});
    assert.equal(sales.rows.find(row=>row.id===receipt.transactionId).reservationNo,receipt.reservationNo);
    assert.equal((await db.doc('reservation/'+boothId+'/tickets/'+receipt.reservationNo).get()).get('uid'),buyer.id);
  }
});

test('two gym clubs have separate managers, reservations and settlement balances',async()=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), users=db.collection('users');
  const admin=users.doc(), buyer=users.doc(), rep=users.doc();
  await admin.set({role:'admin1',status:'active'});
  await buyer.set({name:'테스트 회원',role:'member',status:'active',balance:500});
  await rep.set({role:'booth_rep',status:'active'});
  const call=(fn,user,data)=>fn.run({auth:{uid:user.id,token:{auth_time:1,email_verified:true}},data});
  const location={floor:3,roomId:'gym'};
  const clubs=[100,200].map(price=>({...location,name:'전시 '+price,visible:true,creationKey:randomUUID(),products:[{name:'체험',price}]}));
  const [first,second,retry]=await Promise.all([clubs[0],clubs[1],clubs[0]].map(input=>call(saveFestivalBooth,admin,input)));
  assert.notEqual(first.boothId,second.boothId);
  assert.deepEqual([first.boothId,second.boothId].sort(),['booth-3200-gym-01','booth-3200-gym-02']);
  assert.deepEqual(first,retry);
  await assert.rejects(call(setFestivalBoothManager,admin,{assigned:true,uid:rep.id,location:{...location,name:'체육관'}}),{code:'failed-precondition'});
  await call(setFestivalBoothManager,admin,{assigned:true,uid:rep.id,boothId:first.boothId});
  await rep.update({boothSession:{authTime:1,boothId:first.boothId}});
  await assert.rejects(call(saveFestivalBooth,rep,{...clubs[1],id:second.boothId}),{code:'permission-denied'});
  for(const [i,{boothId}] of [first,second].entries()){
    const item=clubs[i].products[0];
    const order=await call(festivalDesk,buyer,{action:'reserve',boothId,operationId:'gym-booking-'+i,items:[{...item,index:0,quantity:1}]});
    const receipt=await call(processOrderPayment,buyer,{orderId:order.orderId});
    assert.equal(receipt.reservationNo,boothId+'-0001');
    assert.equal((await db.doc('reservation/'+boothId+'/tickets/'+receipt.reservationNo).get()).get('uid'),buyer.id);
  }
  for(const [i,{boothId}] of [first,second].entries()){
    const settlement=await users.doc('booth-'+boothId).get();
    assert.equal(settlement.get('settlementBoothId'),boothId);
    assert.equal(settlement.get('balance'),clubs[i].products[0].price);
  }
  const registry = db.doc('info/booths/counters/gym');
  await registry.update({last:98});
  const last = {...clubs[0],creationKey:randomUUID()};
  const result = await call(saveFestivalBooth,admin,last);
  assert.equal(result.boothId,'booth-3200-gym-99');
  await assert.rejects(call(saveFestivalBooth,admin,{...last,creationKey:randomUUID()}),{code:'resource-exhausted'});
  assert.deepEqual(await call(saveFestivalBooth,admin,last),result);
  assert.deepEqual(await call(saveFestivalBooth,admin,clubs[0]),first);

  const id=first.boothId;
  const find=async includeArchived=>(await call(listManagedFestivalBooths,admin,{includeArchived})).booths.find(b=>b.id===id);
  const archive={action:'archive',id,version:(await find(false)).deleteVersion};
  await assert.rejects(call(saveFestivalBooth,rep,archive),{code:'permission-denied'});
  await assert.rejects(call(saveFestivalBooth,admin,{...archive,id:'council-photo'}),{code:'failed-precondition'});
  await assert.rejects(call(saveFestivalBooth,admin,{...archive,action:'delete'}),{code:'failed-precondition'});
  await call(saveFestivalBooth,admin,archive);
  assert.equal(await find(false),undefined);
  assert.equal((await find(true)).archived,true);
  assert.equal((await call(listFestivalBooths,admin,{})).booths.some(b=>b.id===id),false);
  assert.equal((await rep.get()).get('boothSession'),undefined);
  assert.equal((await users.doc('booth-'+id).get()).get('balance'),100);
  assert.equal((await db.doc('reservation/'+id+'/tickets/'+id+'-0001').get()).get('uid'),buyer.id);
  for(const action of ['queue','sales','refundInbox']) await call(festivalDesk,admin,{action,boothId:id});
  for(const action of ['order','setOnsiteQrEnabled']) await assert.rejects(call(festivalDesk,admin,{action,boothId:id,enabled:true}));
  await assert.rejects(call(festivalDesk,buyer,{action:'reserve',boothId:id}),{code:'failed-precondition'});
  await assert.rejects(call(saveFestivalBooth,admin,{...clubs[0],id}),{code:'failed-precondition'});
  await assert.rejects(call(setFestivalBoothManager,admin,{assigned:true,uid:rep.id,boothId:id}),{code:'failed-precondition'});
});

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
  const call = (fn,uid,data)=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});
  const reserve = {action:'reserve',boothId:booth.id,operationId:'purchase',items:[{index:0,name:'체험',price:80,quantity:2},{index:1,name:'안내',price:0,quantity:1}]};
  const beforeBooking = Date.now();
  const booking = await call(festivalDesk,buyer.id,reserve);
  assert.deepEqual(await call(festivalDesk,buyer.id,reserve),booking);
  const orderRef = db.doc('bank/checkout/orders/'+booking.orderId);
  const expiresAt = (await orderRef.get()).get('expiresAt').toMillis();
  assert.ok(expiresAt >= beforeBooking+300000 && expiresAt <= Date.now()+300000);
  const extend = (uid, time) => call(extendReservationPayment,uid,{id:booking.orderId,council:false,expiresAt:time});
  await assert.rejects(extend(rep.id,expiresAt),{code:'permission-denied'});
  const site=db.doc('info/site');
  await site.set({reservationsEnabled:false},{merge:true});
  try {
    assert.equal((await call(festivalDesk,buyer.id,{action:'catalog',boothId:booth.id})).acceptingNow,false);
    await assert.rejects(call(festivalDesk,buyer.id,{...reserve,operationId:'another-operation'}),{code:'failed-precondition'});
    await assert.rejects(extend(buyer.id,expiresAt),{code:'failed-precondition'});
    await assert.rejects(call(processOrderPayment,buyer.id,{orderId:booking.orderId}),{code:'failed-precondition'});
  } finally { await site.update({reservationsEnabled:true}); }
  const updates = await Promise.all([extend(buyer.id,expiresAt),extend(buyer.id,expiresAt)]);
  assert.deepEqual(updates.map(result=>result.expiresAt),[expiresAt+60000,expiresAt+60000]);
  assert.equal((await extend(buyer.id,expiresAt+60000)).expiresAt,expiresAt+120000);
  const replay = await call(festivalDesk,buyer.id,reserve);
  assert.equal(replay.orderId,booking.orderId);
  assert.equal(replay.expiresAt,expiresAt+120000);
  const own = () => call(festivalDesk,buyer.id,{action:'own'});
  assert.ok((await own()).rows.some(row=>row.id === booking.orderId && row.status === 'payment_pending'));
  const tickets = db.collection('reservation/'+booth.id+'/tickets');
  assert.equal((await tickets.get()).size,0);
  const updated = {id:booth.id,name:'동아리',products:[{name:'새 체험',price:120},...products.map(p=>({...p,price:p.price+1}))]};
  await assert.rejects(call(saveFestivalBooth,buyer.id,updated),{code:'permission-denied'});
  await call(saveFestivalBooth,rep.id,updated);
  assert.equal((await call(festivalDesk,buyer.id,{action:'catalog',boothId:booth.id})).menus[0].price,120);
  const pay = ()=>call(processOrderPayment,buyer.id,{orderId:booking.orderId});
  await assert.rejects(pay,{code:'failed-precondition'});
  assert.equal((await tickets.get()).size,0);
  await buyer.update({balance:500});
  const saved = (await booth.get()).get('products');
  await booth.update({products:saved.map(p=>({...p,soldOut:true}))});
  await assert.rejects(pay(),{code:'failed-precondition'});
  assert.equal((await buyer.get()).get('balance'),500);
  await booth.update({products:saved});
  const receipts = await Promise.all([pay(),pay()]);
  assert.equal(receipts[0].transactionId,receipts[1].transactionId);
  assert.equal((await tickets.get()).size,1);
  assert.equal((await buyer.get()).get('balance'),340);
  assert.equal((await readProfile(db,booking.shopId)).get('balance'),160);
  assert.equal(receipts[0].reservationId,booth.id+'-0001');
  assert.equal(receipts[1].reservationNo,receipts[0].reservationId);
  const row = tickets.doc(receipts[0].reservationId);
  assert.equal((await row.get()).get('reservationNo'),row.id);
  assert.equal((await orderRef.get()).get('waitRowId'),row.id);
  assert.equal((await db.doc('bank/ledger/transactions/'+receipts[0].transactionId).get()).get('reservationId'),row.id);
  assert.ok(saved[1].productId);
  assert.deepEqual((await row.get()).get('items')[0],{productId:saved[1].productId,name:'체험',price:80,quantity:2});
  const handle = next=>call(festivalDesk,rep.id,{action:'advance',boothId:booth.id,rowId:row.id,next});
  await handle('held');
  await handle('no_show');
  const refund=()=>call(festivalDesk,rep.id,{action:'refund',boothId:booth.id,saleId:receipts[0].transactionId});
  await assert.rejects(refund(),{code:'failed-precondition'});
  await handle('picked_up');
  assert.equal((await refund()).status,'refunded');
  assert.equal((await refund()).status,'already_refunded');
  assert.equal((await row.get()).get('status'),'picked_up');
  assert.equal((await buyer.get()).get('balance'),500);
  await assert.rejects(call(festivalDesk,rep.id,{action:'undo',boothId:booth.id,rowId:row.id,status:'picked_up'}),{code:'failed-precondition'});
  const second = db.collection('users').doc();
  await second.set({role:'member',status:'active',name:'테스트',balance:500});
  const pending = await call(festivalDesk,second.id,{...reserve,items:[{index:0,name:'새 체험',price:120,quantity:1}]});
  await assert.rejects(call(processOrderPayment,buyer.id,{orderId:pending.orderId}),{code:'permission-denied'});
  await call(festivalDesk,second.id,{action:'cancelPending',boothId:booth.id,rowId:pending.orderId});
  await assert.rejects(call(processOrderPayment,second.id,{orderId:pending.orderId}),{code:'failed-precondition'});
  const qrOrder = {action:'order',boothId:booth.id,items:[{index:0,name:'새 체험',price:120,quantity:1}]};
  const admin = db.collection('users').doc();
  await admin.set({name:'관리자',role:'admin1',status:'active'});
  const catalog = await call(festivalDesk,admin.id,{action:'products',boothId:booth.id});
  assert.equal(catalog.products[0].name,'새 체험');
  const adminQr = await call(festivalDesk,admin.id,qrOrder);
  const savedQr = await db.doc('bank/checkout/orders/'+adminQr.orderId).get();
  assert.equal(savedQr.get('festivalBoothId'),booth.id);
  assert.equal(savedQr.get('amount'),120);
  await assert.rejects(call(festivalDesk,buyer.id,qrOrder),{code:'permission-denied'});
  const onsite = await call(festivalDesk,rep.id,qrOrder);
  const setQr = uid => call(festivalDesk,uid,{action:'setOnsiteQrEnabled',boothId:booth.id,enabled:false});
  await assert.rejects(setQr(buyer.id),{code:'permission-denied'});
  await setQr(rep.id);
  await assert.rejects(call(festivalDesk,admin.id,qrOrder),{code:'failed-precondition'});
  await assert.rejects(call(festivalDesk,rep.id,qrOrder),{code:'failed-precondition'});
  await assert.rejects(call(processOrderPayment,second.id,{orderId:onsite.orderId}),{code:'failed-precondition'});
});

test('council onsite QR obeys the booth switch and settles as one council ticket', async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const {issueCouncilOnsiteOrder} = await import('../reservation/index.js');
  const db=getFirestore(), buyer=db.collection('users').doc(), staff=db.collection('users').doc();
  await db.doc('reservation/council/settings/event').set({breakActive:false,pauses:{}},{mergeFields:['breakActive','pauses']});
  await Promise.all([
    buyer.set({name:'학생',role:'member',status:'active',balance:20000}),
    staff.set({name:'담당',role:'field_admin',workBooth:'council',status:'active'}),
  ]);
  const call=(fn,uid,data)=>fn.run({auth:{uid,token:{email_verified:true,auth_time:1}},data});
  const admin=db.collection('users').doc();
  await admin.set({name:'관리자',role:'admin1',status:'active'});
  const toggle=enabled=>call(festivalDesk,admin.id,{action:'setOnsiteQrEnabled',boothId:'council',enabled});
  const issue=(uid=staff.id)=>call(issueCouncilOnsiteOrder,uid,{items:[{menuId:'tteokbokki',quantity:1}]});
  await toggle(false);
  await assert.rejects(issue,{code:'failed-precondition'});
  await assert.rejects(()=>issue(admin.id),{code:'failed-precondition'});
  await toggle(true);
  await assert.rejects(()=>issue(buyer.id),{code:'permission-denied'});
  const options={action:'setQueueSettings',boothId:'council-food',reservationEnabled:false,alertAhead:3};
  await call(festivalDesk,staff.id,options);
  const {getPublicSettings}=await import('../reservation/index.js');
  assert.equal((await call(getPublicSettings,buyer.id,{})).onsiteOnly,true);
  const data={operationId:crypto.randomUUID(),items:[{menuId:'tteokbokki',quantity:1}]};
  const adminOrder=await call(issueCouncilOnsiteOrder,admin.id,data);
  assert.deepEqual(await call(issueCouncilOnsiteOrder,admin.id,data),adminOrder);
  await call(festivalDesk,admin.id,{...options,reservationEnabled:true,alertAhead:1});
  const adminQr=await db.doc('bank/checkout/orders/'+adminOrder.orderId).get();
  assert.equal(adminQr.get('source'),'councilOnsite');
  assert.equal(adminQr.get('items')[0].menuId,'tteokbokki');
  const order=await issue();
  const pay=()=>call(processOrderPayment,buyer.id,{orderId:order.orderId});
  await toggle(false);
  await assert.rejects(pay,{code:'failed-precondition'});
  assert.equal((await buyer.get()).get('balance'),20000);
  await toggle(true);
  const receipts=await Promise.all([pay(),pay()]);
  assert.equal(receipts[0].transactionId,receipts[1].transactionId);
  assert.match(receipts[0].reservationId,/^council-food-\d{4,}$/);
  assert.equal(receipts[1].reservationNo,receipts[0].reservationId);
  const ticket=await db.doc('reservation/council/tickets/'+receipts[0].reservationId).get();
  assert.equal(ticket.get('reservationNo'),ticket.id);
  assert.equal((await db.doc('bank/ledger/transactions/'+receipts[0].transactionId).get()).get('reservationId'),ticket.id);
  assert.equal(ticket.get('currentStatus'),'waiting');
  assert.equal(ticket.get('paymentStatus'),'paid');
  assert.equal((await buyer.get()).get('balance'),20000-ticket.get('menuPrice'));

  await db.doc('reservation/council/settings/event').set({
    acceptingReservations:true, reservationStartAt:Timestamp.fromMillis(Date.now()-60000),
    reservationEndAt:Timestamp.fromMillis(Date.now()+600000)
  });
  const id='booking-extension-council';
  const expiresAt=Date.now()+300000;
  const checkout=db.doc('bank/checkout/reservationCheckouts/'+id);
  await checkout.set({status:'pending',expiresAt:Timestamp.fromMillis(expiresAt)});
  await db.doc('reservation/council/tickets/'+id).set({customerUid:buyer.id,currentStatus:'payment_pending'});
  const request={id,council:true,expiresAt};
  await assert.rejects(call(extendReservationPayment,staff.id,request),{code:'permission-denied'});
  assert.equal((await call(extendReservationPayment,buyer.id,request)).expiresAt,expiresAt+60000);
  await checkout.update({expiresAt:Timestamp.fromMillis(Date.now()-1)});
  await assert.rejects(call(extendReservationPayment,buyer.id,request),{code:'failed-precondition'});
});

test('council checkout uses the original five-minute deadline and cannot be reopened after expiry', async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const reservationId = 'council-checkout-window';
  const createdAt = Date.now()-30000;
  const event = db.doc('reservation/council/settings/event');
  await event.set({acceptingReservations:true, reservationStartAt:Timestamp.fromMillis(createdAt),
    reservationEndAt:Timestamp.fromMillis(createdAt+600000)});
  const body = {reservationId,reservationNo:'R-1001',amount:3000,menuName:'메뉴'};
  await db.doc('reservation/council/tickets/'+reservationId).set({
    customerUid:'checkout-owner',currentStatus:'payment_pending',createdAt:Timestamp.fromMillis(createdAt),
    reservationNo:body.reservationNo,menuPrice:body.amount
  });
  async function open() {
    const timestamp = String(Date.now());
    const signature = createHmac('sha256',process.env.RESERVATION_PAYMENT_SHARED_SECRET)
      .update(timestamp+'.'+JSON.stringify(body)).digest('hex');
    const headers = {'x-reservation-timestamp':timestamp,'x-reservation-signature':signature};
    const res = new EventEmitter();
    res.status = code => { res.statusCode = code; return res; };
    res.json = () => res.emit('finish');
    await createReservationCheckout({method:'POST',body,headers,get:name=>headers[name]},res);
    return res.statusCode;
  }
  assert.equal(await open(),200);
  await event.update({reservationEndAt:Timestamp.fromMillis(Date.now()-1)});
  assert.equal(await open(),400);
  await event.update({reservationEndAt:Timestamp.fromMillis(createdAt+600000)});
  const ref=db.doc('bank/checkout/reservationCheckouts/'+reservationId);
  assert.equal((await ref.get()).get('expiresAt').toMillis(),createdAt+300000);
  const expiredAt=Date.now()-1000;
  await ref.update({expiresAt:Timestamp.fromMillis(expiredAt)});
  assert.equal(await open(),400);
  assert.equal((await ref.get()).get('expiresAt').toMillis(),expiredAt);
});

test('site-wide onsite and reservation switches stop only their own payments',async(t)=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const {saveOperationalConfig}=await import('../bank/index.js');
  const {issueCouncilOnsiteOrder}=await import('../reservation/index.js');
  const db=getFirestore(), users=db.collection('users'), site=db.doc('info/site');
  const admin=users.doc(), buyer=users.doc(), booker=users.doc();
  await admin.set({role:'admin1',status:'active'});
  for(const ref of [buyer,booker]) await ref.set({role:'member',name:'회원',status:'active',balance:5000});
  const call=(fn,actor,data)=>fn.run({auth:{uid:actor.id,token:{auth_time:1,email_verified:true}},data});
  const boothId='switch-'+randomUUID().slice(0,8), booth=db.doc('info/booths/items/'+boothId);
  const original=(await site.get()).data(), policy=db.doc('reservation/council/settings/onsiteQr');
  t.after(async()=>{ await booth.delete(); if(original) await site.set(original); else await site.delete(); });
  await policy.set({onsiteQrEnabled:true},{merge:true});
  await db.doc('reservation/council/settings/event').set({breakActive:false,pauses:{}},{mergeFields:['breakActive','pauses']});
  await booth.set({name:'스위치 부스',visible:true,products:[],roomId:'garden',floor:1});
  await call(saveFestivalBooth,admin,{id:boothId,name:'스위치 부스',visible:true,roomId:'garden',floor:1,products:[{name:'체험',price:100}]});
  const save=change=>call(saveOperationalConfig,admin,{config:{festivalName:'축제',minPayment:1,maxPayment:1000000,maxTopupAmount:50000,
    qrExpirySeconds:60,systemOpen:true,paymentsEnabled:true,refundEnabled:true,topupEnabled:true,autoTopupEnabled:true,...change}});
  const items=[{index:0,name:'체험',price:100,quantity:1}];
  const sell=()=>call(festivalDesk,admin,{action:'order',boothId,items});
  const book=()=>call(festivalDesk,booker,{action:'reserve',boothId,operationId:randomUUID(),items});
  const council=()=>call(issueCouncilOnsiteOrder,admin,{items:[{menuId:'tteokbokki',quantity:1}]});
  const pay=(actor,order)=>call(processOrderPayment,actor,{orderId:order.orderId});
  const stopped={code:'failed-precondition',message:/현장 결제/};

  await save({onsitePaymentsEnabled:true,reservationsEnabled:true});
  const shown=await sell(), shownCouncil=await council();
  await save({onsitePaymentsEnabled:false,reservationsEnabled:true});
  await assert.rejects(sell(),stopped);
  await assert.rejects(council(),stopped);
  await assert.rejects(pay(buyer,shown),stopped);
  await assert.rejects(pay(buyer,shownCouncil),stopped);
  assert.equal((await buyer.get()).get('balance'),5000);
  assert.equal((await pay(booker,await book())).ok,true);

  await save({onsitePaymentsEnabled:true,reservationsEnabled:false});
  await assert.rejects(book(),{code:'failed-precondition'});
  assert.equal((await pay(buyer,shown)).ok,true);
  assert.equal((await pay(buyer,shownCouncil)).ok,true);

  // 이 설정을 모르는 이전 화면에서 저장해도 꺼 둔 상태가 풀리지 않는다.
  await save({onsitePaymentsEnabled:false,reservationsEnabled:true});
  await save({});
  assert.equal((await site.get()).get('onsitePaymentsEnabled'),false);
});

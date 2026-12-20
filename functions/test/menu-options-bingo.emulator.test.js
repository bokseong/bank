import test from 'node:test';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {saveFestivalBooth, festivalDesk, getBingoBoard, markBingoFromTransaction} from '../bank/index.js';

const db = () => getFirestore();

test('grade three manages the event without changing booth or site settings', async t => {
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const {setBingoOfficer,getBingoOfficerQr,listBingoEntrants,saveOperationalConfig}=await import('../bank/index.js');
  const site=db().doc('info/site'), before=await site.get();
  const booth=db().doc('info/booths/items/bingo-scope-test');
  t.after(async()=>{await booth.delete(); if(before.exists) await site.set(before.data()); else await site.delete();});
  await booth.set({name:'기존 이름',products:[]});
  await site.set({systemOpen:true,bingoEnabled:true},{merge:true});
  const call=(fn,role,data={})=>fn.run({auth:{uid:'scope-'+role,token:{email_verified:true}},data});
  for (const role of ['admin2','admin3']) await db().doc('users/scope-'+role).set({role,status:'active'});
  for (const [fn,data] of [[getBingoOfficerQr,{}],[listBingoEntrants,{}],[saveOperationalConfig,{bingoEnabled:false}],[setBingoOfficer,{action:'listSpots'}]])
    await assert.rejects(call(fn,'admin2',data),{code:'permission-denied'});
  await call(saveOperationalConfig,'admin3',{bingoEnabled:false,config:{systemOpen:false}});
  assert.equal((await site.get()).get('systemOpen'),true);
  assert.equal((await site.get()).get('bingoEnabled'),false);
  await call(getBingoOfficerQr,'admin3');
  await call(listBingoEntrants,'admin3');
  await call(setBingoOfficer,'admin3',{action:'assignSpot',spot:'photo',id:booth.id,name:'변경 금지'});
  assert.equal((await booth.get()).get('name'),'기존 이름');
  assert.equal((await booth.get()).get('bingoSpot'),'photo');
  await assert.rejects(call(saveOperationalConfig,'admin3',{festivalEnded:true}),{code:'permission-denied'});
});

test('menu options are priced by the server and the ticket flag is ignored', async () => {
  const id = 'options-test';
  const auth = {uid:'options-rep',token:{email_verified:true,auth_time:1}};
  await db().doc('users/'+auth.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:id,authTime:1}});
  await db().doc('info/booths/items/'+id).set({managerUids:[auth.uid],floor:2,roomId:'c1-5'});
  await db().doc('info/site').set({systemOpen:true,paymentsEnabled:true,qrExpirySeconds:60});
  const tteok = {name:'떡볶이',price:3000,description:'',optionGroups:[
    {name:'맛',multi:false,required:true,options:[{name:'순한맛',extra:0},{name:'매운맛',extra:0}]},
    {name:'토핑',multi:true,required:false,options:[{name:'치즈',extra:500},{name:'계란',extra:300}]},
  ]};
  const ticket = {name:'입장권',price:900,description:'',ticket:true,optionGroups:tteok.optionGroups};
  await saveFestivalBooth.run({auth,data:{id,name:'떡볶이집',products:[tteok,ticket]}});
  const desk = (action,fields={}) => festivalDesk.run({auth,data:{action,boothId:id,...fields}});
  const catalog = (await desk('products')).products;
  assert.equal(catalog[0].optionGroups.length,2);
  // 입장권 기능은 없다. 예전 화면이 ticket을 보내도 일반 메뉴로 저장한다.
  assert.equal(catalog[1].price,900);
  assert.equal(catalog[1].ticket,undefined);

  const line = (choices,quantity=1) => ({index:0,name:tteok.name,price:tteok.price,quantity,choices});
  const {orderId} = await desk('order',{items:[line([[1],[0,1]],2),line([[0]])]});
  const order = (await db().doc('bank/checkout/orders/'+orderId).get()).data();
  assert.equal(order.amount,(3800*2)+3000);
  assert.ok(order.items.some(item => item.name==='떡볶이 (매운맛, 치즈, 계란)' && item.price===3800 && item.baseName==='떡볶이'));
  // 필수 옵션 누락, 단일 선택에 두 개, 없는 항목은 거절한다.
  for (const choices of [[[]],[[0,1]],[[0],[5]]]) {
    await assert.rejects(desk('order',{items:[line(choices)]}),{code:'failed-precondition'});
  }
  // 0원 상품도 여러 개 담을 수 있다.
  await saveFestivalBooth.run({auth,data:{id,name:'떡볶이집',products:[tteok,{name:'체험',price:0,description:''}]}});
  const free = await desk('order',{items:[{index:1,name:'체험',price:0,quantity:3}]});
  assert.equal((await db().doc('bank/checkout/orders/'+free.orderId).get()).get('amount'),0);
});

test('bingo cells: only paid receipts count, designated booths fill their own cell, refunds clear them', async () => {
  await db().doc('info/site').set({systemOpen:true,paymentsEnabled:true,bingoEnabled:true},{merge:true});
  const booths = [
    {id:'bingo-food',category:'먹거리',merchantUid:'m-food',floor:2},
    {id:'bingo-play',category:'체험',merchantUid:'m-play',floor:3},
    {id:'bingo-donate',category:'기타',merchantUid:'m-donate',floor:2,bingoDonation:true},
    {id:'bingo-photo',category:'기타',merchantUid:'m-photo',floor:1,bingoSpot:'photo'},
  ];
  for (const booth of booths) await db().doc('info/booths/items/'+booth.id).set(booth);
  const uid = 'bingo-player';
  await db().doc('users/'+uid).set({name:'빙고',role:'member',status:'active',balance:0});
  // 판을 만들기 전 영수증: 0원은 칸을 채우지 않고, 포토부스 결제는 포토부스 칸만 채운다.
  await db().doc('bank/ledger/transactions/pre-free').set({type:'payment',payerUid:uid,boothUid:'m-play',amount:0});
  await db().doc('bank/ledger/transactions/pre-photo').set({type:'payment',payerUid:uid,boothUid:'m-photo',amount:1000});
  const {board} = await getBingoBoard.run({auth:{uid,token:{email_verified:true}},data:{}});
  const cell = id => board.cells.find(c => c.id===id);
  assert.ok(cell('donation') && cell('spot-photo') && cell('spot-keyring') && cell('council-booth'));
  assert.ok(!board.cells.some(c => c.join));
  assert.deepEqual(board.cells.filter(c => c.done).map(c => c.id),['spot-photo']);
  const payCell = board.cells.find(c => c.id.startsWith('pay-'));

  const ref = db().doc('bingo/state/boards/'+uid);
  const fire = async (id,data) => {
    await db().doc('bank/ledger/transactions/'+id).set(data);
    await markBingoFromTransaction.run({data:{data:()=>data},params:{transactionId:id}});
    return (await ref.get()).get('done');
  };
  // 기부 부스 결제는 기부 칸만 채운다.
  let done = await fire('tx-donate',{type:'payment',payerUid:uid,boothUid:'m-donate',amount:1000});
  assert.deepEqual(Object.keys(done).sort(),['donation','spot-photo']);
  // 0원 결제는 아무 칸도 채우지 않는다.
  done = await fire('tx-free',{type:'payment',payerUid:uid,boothUid:'m-play',amount:0});
  assert.deepEqual(Object.keys(done).sort(),['donation','spot-photo']);
  // 체험 부스 유료 결제는 결제 칸이 '아무 부스'일 때만 채운다.
  done = await fire('tx-play',{type:'payment',payerUid:uid,boothUid:'m-play',amount:2000});
  assert.equal(!!done[payCell.id],payCell.id==='pay-any');
  // 환불되면 그 영수증이 채운 칸만 비운다.
  done = await fire('tx-donate-refund',{type:'refund',payerUid:uid,originalTransactionId:'tx-donate',amount:1000});
  assert.equal(done.donation,undefined);
  assert.ok(done['spot-photo']);
  // 환불 뒤 늦게 도착한 결제 알림은 칸을 채우지 않는다.
  await markBingoFromTransaction.run({data:{data:()=>({type:'payment',payerUid:uid,boothUid:'m-donate',amount:1000})},params:{transactionId:'tx-donate'}});
  assert.equal((await ref.get()).get('done').donation,undefined);
});

test('an admin assigns each bingo spot to one booth', async () => {
  const admin = {uid:'spot-admin',token:{email_verified:true}};
  await db().doc('users/'+admin.uid).set({role:'admin1',status:'active'});
  const items = db().collection('info/booths/items');
  await items.doc('spot-a').set({name:'A',floor:1,roomId:'zz-spot-a',bingoDonation:true,products:[]});
  await items.doc('spot-b').set({name:'B',floor:1,roomId:'zz-spot-b',products:[]});
  const save = (id,roomId,bingoSpot) => saveFestivalBooth.run({auth:admin,data:{id,name:id,roomId,floor:1,products:[],bingoSpot}});
  await assert.rejects(save('spot-b','zz-spot-b','stage'),{code:'invalid-argument'});
  await save('spot-b','zz-spot-b','donation');
  assert.equal((await items.doc('spot-b').get()).get('bingoSpot'),'donation');
  assert.equal((await items.doc('spot-a').get()).get('bingoDonation'),false);
  await save('spot-a','zz-spot-a','donation');
  assert.equal((await items.doc('spot-b').get()).get('bingoSpot'),'');
  await save('spot-b','zz-spot-b','keyring');
  assert.equal((await items.doc('spot-a').get()).get('bingoSpot'),'donation');
  assert.equal((await items.doc('spot-b').get()).get('bingoSpot'),'keyring');
});

test('boards made before the redesign are rebuilt and keep officer cells', async () => {
  await db().doc('info/site').set({bingoEnabled:true},{merge:true});
  const uid = 'bingo-old-board';
  await db().doc('users/'+uid).set({name:'옛판',role:'member',status:'active',balance:0});
  const ref = db().doc('bingo/state/boards/'+uid);
  await ref.set({uid,tickets:1,lines:1,cells:[
    {id:'meet-santa',kind:'council',character:'santa',label:'모자 쓴 임원'},
    {id:'cat-먹거리',kind:'booth',category:'먹거리',label:'먹거리 부스에서 결제'},
  ],done:{'meet-santa':{at:1,source:'officer:o1'},'cat-먹거리':{at:2,source:'transaction:x'}}});
  const {listBingoEntrants} = await import('../bank/index.js');
  const admin = {uid:'bingo-reset-admin',token:{email_verified:true}};
  await db().doc('users/'+admin.uid).set({role:'admin1',status:'active'});
  assert.ok(!(await listBingoEntrants.run({auth:admin,data:{}})).rows.some(row => row.uid===uid));
  const {board} = await getBingoBoard.run({auth:{uid,token:{email_verified:true}},data:{}});
  const saved = (await ref.get()).data();
  assert.equal(saved.version,4);
  assert.ok(board.cells.some(cell => cell.id==='spot-keyring'));
  assert.ok(!board.cells.some(cell => cell.id==='cat-먹거리'));
  assert.equal(board.cells.find(cell => cell.character==='santa').done,true);
  assert.deepEqual(Object.keys(saved.done),[board.cells.find(cell => cell.character==='santa').id]);
  // 다시 열어도 같은 판이다.
  assert.deepEqual((await getBingoBoard.run({auth:{uid,token:{email_verified:true}},data:{}})).board.cells,board.cells);
});

test('the 2026 class booth plan creates booths without menus and skips taken rooms', async () => {
  const {CLASS_BOOTHS_2026, classBoothPayload} = await import('../../frontend/js/app/class-booths-2026.js');
  assert.equal(CLASS_BOOTHS_2026.length,16);
  assert.equal(new Set(CLASS_BOOTHS_2026.map(b => b.roomId)).size,16);
  const admin = {uid:'plan-admin',token:{email_verified:true}};
  await db().doc('users/'+admin.uid).set({role:'admin1',status:'active'});
  const plan = CLASS_BOOTHS_2026.find(b => b.roomId==='c2-7');
  const {boothId} = await saveFestivalBooth.run({auth:admin,data:classBoothPayload(plan)});
  const booth = (await db().doc('info/booths/items/'+boothId).get()).data();
  assert.equal(booth.name,plan.name);
  assert.equal(booth.category,'먹거리');
  assert.equal(booth.visible,true);
  assert.deepEqual(booth.products,[]);
  await assert.rejects(saveFestivalBooth.run({auth:admin,data:classBoothPayload(plan)}),{code:'already-exists'});
});

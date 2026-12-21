import {test} from 'node:test';
import {randomBytes, randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {festivalDesk, payReservationCheckout, processOrderPayment, saveFestivalBooth} from '../bank/index.js';
import {paymentSecurity} from '../bank/payment-security.js';
import {startKey,lockExposed} from '../bank/passkeys.js';
import {checkLoginStatus,checkSession} from '../bank/operator-auth.js';

const key=randomBytes(32);
function fixtures(){
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid=randomUUID(), user=db.doc('users/'+uid);
  const auth={uid,token:{email_verified:true,firebase:{sign_in_provider:'password'},auth_time:Math.floor(Date.now()/1000)}};
  const action=(action,data={})=>paymentSecurity(db,auth,{action,...data},key);
  return {db,uid,user,auth,action};
}
const denied={code:'permission-denied'};

test('registration needs existing membership, exposure requires fresh password proof and change to recover',async()=>{
  const {db,user,auth}=fixtures();
  await assert.rejects(startKey(db,auth,'register'),/회원가입/);
  await user.set({status:'active',role:'teacher',createdAt:new Date()});
  await assert.rejects(startKey(db,auth,'register'),/다시 로그인/);
  await user.update({createdAt:new Date(Date.now()-60000)});
  await assert.rejects(lockExposed(db,{uid:auth.uid,token:{email_verified:true,}}),denied);
  await assert.rejects(lockExposed(db,{uid:auth.uid,token:{...auth.token,auth_time:1}}),denied);
  await lockExposed(db,auth);
  await assert.rejects(startKey(db,auth,'register',{},async()=>1),/비밀번호를 변경/);
  const changed=(await user.get()).get('passkeyLockedAt').toMillis()+1000;
  auth.token.auth_time=Math.ceil(changed/1000);
  const start=await startKey(db,auth,'register',{},async()=>changed);
  assert.equal(start.options.authenticatorSelection.userVerification,'required');
});

test('first sign-in, normal operator sessions and passkey revocation checks',()=>{
  checkLoginStatus(undefined);
  assert.throws(()=>checkLoginStatus({status:'suspended'}), {
    ...denied, message:/\[ACCOUNT_SUSPENDED\]/, details:{reason:'account_suspended'}
  });
  for (const user of [{withdrawalId:'pending'},{systemMerchant:true}])
    assert.throws(()=>checkLoginStatus(user), error=>error.code===denied.code && !error.details?.reason);
  for (const role of ['member','teacher','booth_rep','admin','admin1','admin2','field_admin','admin3','deposit_checker']){
    const profile={status:'active',role,passkeyId:'key'};
    const auth={token:{firebase:{sign_in_provider:'password'}}};
    checkSession(profile,auth);
    auth.token.passkeyLogin='key';auth.token.passkeyRole=role;
    assert.throws(()=>checkSession(profile,auth),denied);
    auth.token.firebase.sign_in_provider='custom';
    checkSession(profile,auth);
    assert.throws(()=>checkSession({...profile,passkeyLockedAt:new Date()},auth),denied);
    assert.throws(()=>checkSession({...profile,role:'changed'},auth),denied);
  }
});

test('Firestore keeps administrator access and rejects mismatched or locked passkey sessions',async t=>{
  const {db,user,uid}=fixtures();
  const {initializeApp,deleteApp}=await import('firebase/app');
  const {getFirestore:clientDb,connectFirestoreEmulator,doc,getDocFromServer,terminate}=await import('firebase/firestore');
  const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const path='reservation/council/settings/'+randomUUID();
  await db.doc(path).set({value:'test'});
  await user.set({role:'admin1',status:'active',passkeyId:'bound'});
  t.after(async()=>{await user.delete();await db.doc(path).delete();});
  function reader(claims) {
    const app=initializeApp({projectId:process.env.GCLOUD_PROJECT,apiKey:'demo-only'},randomUUID());
    const client=clientDb(app);
    connectFirestoreEmulator(client,host,Number(port),{mockUserToken:{sub:uid,email_verified:true,...claims}});
    t.after(async()=>{await terminate(client);await deleteApp(app);});
    return (target=path)=>getDocFromServer(doc(client,target));
  }
  await assert.rejects(reader({email_verified:false})(),denied);
  const normal=reader({firebase:{sign_in_provider:'password'}});
  const claims={firebase:{sign_in_provider:'custom'},passkeyLogin:'bound',passkeyRole:'admin1'};
  const passkey=reader(claims);
  assert.equal((await normal()).get('value'),'test');
  assert.equal((await passkey()).get('value'),'test');
  await assert.rejects(reader({...claims,passkeyLogin:'wrong'})(),denied);
  await user.update({passkeyLockedAt:new Date()});
  await assert.rejects(passkey(),denied);
  await user.update({role:'member'});
  await assert.rejects(normal(),denied);

  // The site listener must follow the canonical document and reject stale access.
  const route=db.doc('users/_directory/profileIds/'+uid);
  const member=db.collection('users').doc();
  t.after(async()=>{await route.delete();await member.delete();});
  await route.set({profileId:member.id});
  await member.set({uid,role:'member',status:'active',passkeyId:'bound'});
  await normal('info/site');
  await assert.rejects(passkey('info/site'),denied);
  for (const change of [{uid:'other'}, {status:'suspended'}, {withdrawalId:'busy'}, {systemMerchant:true}]) {
    await member.set({uid,role:'member',status:'active',...change});
    await assert.rejects(normal('info/site'),denied);
  }
});

test('unsupported payment methods cannot pay or enroll; require fresh login to select another method',async()=>{
  const {user,auth,action}=fixtures();
  await user.set({role:'teacher',status:'active',paymentSecurity:{method:'otp',version:'old'}});
  await assert.rejects(action('beginPaymentOtp'),{code:'failed-precondition'});
  await assert.rejects(action('savePayment',{method:'otp'}),{code:'failed-precondition'});
  await assert.rejects(action('approvePayment',{target:'change',code:'123456'}),{code:'failed-precondition'});
  auth.token.auth_time=1;
  await assert.rejects(action('savePayment',{method:'none'}),{code:'failed-precondition'});
  auth.token.auth_time=Math.floor(Date.now()/1000);
  await action('savePayment',{method:'pin',newCode:'123456'});
  assert.equal((await user.get()).get('paymentSecurity.method'),'pin');
});

test('PIN protects both payment endpoints, amount and order; paid retry is idempotent; switching off requires the PIN',async()=>{
  const {db,user,auth,action}=fixtures();
  await user.set({role:'member',status:'active',name:'테스트',balance:5000});
  const id='proof-test',rep={uid:randomUUID(),token:{email_verified:true,auth_time:1}};
  await db.doc('users/'+rep.uid).set({role:'booth_rep',status:'active',boothSession:{boothId:id,authTime:1}});
  await db.doc('info/booths/items/'+id).set({managerUids:[rep.uid],floor:2,roomId:'c1-7'});
  await db.doc('info/site').set({systemOpen:true,paymentsEnabled:true,qrExpirySeconds:60});
  await saveFestivalBooth.run({auth:rep,data:{id,name:'카페',products:[{name:'음료',price:1000,description:'주스'}]}});
  const order=async()=> (await festivalDesk.run({auth:rep,data:{action:'order',boothId:id,index:0,name:'음료'}})).orderId;
  const first=await order(),second=await order();
  const pay=(orderId,approval)=>processOrderPayment.run({auth,data:{orderId,approval}});
  const pin='246813';
  await action('savePayment',{method:'pin',newCode:pin});
  const target='bank/checkout/orders/'+first;
  const approve=(amount,code=pin)=>action('approvePayment',{amount,target,code});
  await assert.rejects(action('savePayment',{method:'none'}),denied);
  await assert.rejects(approve(1000,'123456'),{code:'invalid-argument'});
  await assert.rejects(pay(first),denied);
  await assert.rejects(pay(first,(await approve(999)).approval),denied);
  const {approval}=await approve(1000);
  await assert.rejects(pay(second,approval),denied);
  const checkoutId='council-9000000000001';
  await db.doc('reservation/council/settings/event').set({acceptingReservations:true,
    reservationStartAt:new Date(Date.now()-60000),reservationEndAt:new Date(Date.now()+600000)});
  await db.doc('users/reservation-system').set({systemMerchant:true,role:'settlement',status:'active',balance:0});
  await db.doc('reservation/council/tickets/'+checkoutId).set({customerUid:auth.uid,menuId:'odeng',menuPrice:1000,
    currentStatus:'payment_pending',reservationId:checkoutId,reservationNo:checkoutId,paymentCheckoutId:checkoutId});
  await db.doc('bank/checkout/reservationCheckouts/'+checkoutId).set({status:'pending',amount:1000,
    reservationId:checkoutId,reservationNo:checkoutId,expiresAt:new Date(Date.now()+60000)});
  await assert.rejects(payReservationCheckout.run({auth,data:{checkoutId,approval}}),denied);
  const receipt=await pay(first,approval);
  assert.equal((await pay(first,approval)).transactionId,receipt.transactionId);
  assert.equal((await user.get()).get('balance'),4000);
  assert.equal((await db.doc('paymentApprovals/'+approval).get()).exists,false);
  const change=await action('approvePayment',{target:'change',code:pin});
  await action('savePayment',{method:'none',...change});
  assert.equal((await user.get()).get('paymentSecurity.method'),'none');
  await pay(second);
  assert.equal((await user.get()).get('balance'),3000);
});

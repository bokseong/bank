import {test} from 'node:test';
import {randomBytes, randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {getFirestore} from 'firebase-admin/firestore';
import {TOTP} from 'otpauth';
import {festivalDesk, payReservationCheckout, processOrderPayment, saveFestivalBooth} from '../bank/index.js';
import {paymentSecurity} from '../bank/payment-security.js';
import {startKey,lockExposed} from '../bank/passkeys.js';
import {requireOperatorProof} from '../bank/operator-auth.js';

const key=randomBytes(32);
function fixtures(){
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), uid=randomUUID(), user=db.doc('users/'+uid);
  const auth={uid,token:{firebase:{sign_in_provider:'password'},auth_time:Math.floor(Date.now()/1000)}};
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
  await assert.rejects(lockExposed(db,{uid:auth.uid,token:{}}),denied);
  await assert.rejects(lockExposed(db,{uid:auth.uid,token:{...auth.token,auth_time:1}}),denied);
  await lockExposed(db,auth);
  await assert.rejects(startKey(db,auth,'register',{},async()=>1),/비밀번호를 변경/);
  const changed=(await user.get()).get('passkeyLockedAt').toMillis()+1000;
  auth.token.auth_time=Math.ceil(changed/1000);
  const start=await startKey(db,auth,'register',{},async()=>changed);
  assert.equal(start.options.authenticatorSelection.userVerification,'required');
});

test('operator OTP exemption requires a matching custom login and an unblocked key',async()=>{
  const {db,auth}=fixtures();
  const profile={status:'active',role:'admin2',passkeyId:'key'};
  const settings=db.doc('info/site'), old=await settings.get();
  await settings.set({operatorAuth:{enabled:true,version:'test'}});
  try {
    auth.token.passkeyLogin='key';auth.token.passkeyRole='admin2';
    await assert.rejects(requireOperatorProof(db,profile,auth),denied);
    auth.token.firebase.sign_in_provider='custom';
    await requireOperatorProof(db,profile,auth);
    await assert.rejects(requireOperatorProof(db,{...profile,passkeyLockedAt:new Date()},auth),denied);
    await assert.rejects(requireOperatorProof(db,{...profile,role:'admin1'},auth),denied);
  } finally { if(old.exists) await settings.set(old.data()); else await settings.delete(); }
});

test('PIN protects both payment endpoints, amount and order; paid retry is idempotent; OTP cannot be reused',async()=>{
  const {db,user,auth,action}=fixtures();
  await user.set({role:'member',status:'active',name:'테스트',balance:5000});
  const id='proof-test',rep={uid:randomUUID(),token:{auth_time:1}};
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
  const checkoutId=randomUUID();
  await db.doc('reservation/council/settings/event').set({acceptingReservations:true,
    reservationStartAt:new Date(Date.now()-60000),reservationEndAt:new Date(Date.now()+600000)});
  await db.doc('users/reservation-system').set({systemMerchant:true,role:'settlement',status:'active',balance:0});
  await db.doc('reservation/council/tickets/'+checkoutId).set({customerUid:auth.uid,menuId:'odeng',menuPrice:1000,
    currentStatus:'payment_pending',paymentCheckoutId:checkoutId});
  await db.doc('bank/checkout/reservationCheckouts/'+checkoutId).set({status:'pending',amount:1000,
    reservationId:checkoutId,expiresAt:new Date(Date.now()+60000)});
  await assert.rejects(payReservationCheckout.run({auth,data:{checkoutId,approval}}),denied);
  const receipt=await pay(first,approval);
  assert.equal((await pay(first,approval)).transactionId,receipt.transactionId);
  assert.equal((await user.get()).get('balance'),4000);
  assert.equal((await db.doc('paymentApprovals/'+approval).get()).exists,false);
  const change=await action('approvePayment',{target:'change',code:pin});
  const {secret}=await action('beginPaymentOtp');
  const code=new TOTP({secret}).generate();
  await action('savePayment',{method:'otp',newCode:code,...change});
  await assert.rejects(approve(1000,code),{code:'invalid-argument'});
  await assert.rejects(action('savePayment',{method:'none',...change}),denied);
});

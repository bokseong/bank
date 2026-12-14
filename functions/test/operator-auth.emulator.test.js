import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {TOTP} from 'otpauth';
import {isOperator, requireOperatorProof, checkLoginStatus} from '../bank/operator-auth.js';
import {operatorAction} from '../bank/operator-otp.js';
import {adjustUserBalance, listPaymentRecovery, festivalDesk} from '../bank/index.js';

const denied = {code:'permission-denied'};
const session = () => randomBytes(16).toString('hex');
const authFor = uid => ({uid,token:{email_verified:true,email:uid+'@example.invalid',
  auth_time:Math.floor(Date.now()/1000),operatorSession:session()}});

test('only operators use step-up authentication, first login can create a profile', () => {
  for (const role of ['admin','admin1','admin2','field_admin','admin3','deposit_checker'])
    assert.ok(isOperator({role}));
  for (const role of ['member','teacher','booth_rep','class_rep','student'])
    assert.equal(isOperator({role}),false);
  checkLoginStatus(undefined);
  checkLoginStatus({role:'admin1',status:'active'});
  for (const profile of [{status:'suspended'}, {withdrawalId:'pending'}, {systemMerchant:true}])
    assert.throws(()=>checkLoginStatus(profile),denied);
});

test('OTP enrollment, switching policy, new logins, replay protection, role changes and lockout',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db=getFirestore(), a=authFor(randomUUID()), b=authFor(randomUUID()), member=authFor(randomUUID());
  const site=db.doc('info/site'), previous=await site.get();
  const key=randomBytes(32).toString('base64');
  const invoke=(auth,action,fields={})=>operatorAction(db,{auth,data:{action,...fields}},()=>key);
  const profile = role => ({role,status:'active',balance:0});
  const person=auth=>db.doc('users/'+auth.uid);
  const proof=auth=>db.doc('operatorSessions/'+auth.token.operatorSession);
  const factor=auth=>db.doc('operatorFactors/'+auth.uid);
  t.after(async()=>{
    if (previous.exists) await site.set(previous.data()); else await site.delete();
    for(const auth of [a,b,member]) await Promise.all([person(auth).delete(),proof(auth).delete(),factor(auth).delete()]);
  });
  await site.set({systemOpen:true});
  await person(a).set(profile('admin1')); await person(b).set(profile('deposit_checker'));
  await person(member).set(profile('member'));
  await assert.rejects(invoke(member,'begin'),denied);
  await requireOperatorProof(db,profile('admin1'),a);
  assert.equal((await invoke(b,'status')).required,false);
  await assert.rejects(invoke(b,'policy',{enabled:true,version:'initial'}),denied);
  await assert.rejects(invoke(a,'policy',{enabled:true,version:'initial'}),denied);
  a.token.email_verified=false;
  assert.equal((await invoke(a,'status',{setup:true})).verifyEmail,true);
  await assert.rejects(invoke(a,'begin'),denied);
  a.token.email_verified=true;
  const {secret}=await invoke(a,'begin');
  assert.ok(!JSON.stringify((await factor(a).get()).data()).includes(secret));
  const code = new TOTP({secret}).generate();
  await assert.rejects(invoke(authFor(a.uid),'verify',{code}),{code:'failed-precondition'});
  await invoke(a,'verify',{code});
  const policy=await invoke(a,'policy',{enabled:true,version:'initial'});
  await requireOperatorProof(db,profile('admin1'),a);
  await assert.rejects(invoke(a,'begin'),denied);
  await assert.rejects(invoke(a,'verify',{code}),{code:'invalid-argument'});
  const other=authFor(a.uid);
  await assert.rejects(requireOperatorProof(db,profile('admin1'),other),denied);
  await assert.rejects(requireOperatorProof(db,profile('admin2'),a),denied);
  await assert.rejects(requireOperatorProof(db,profile('admin1'),{uid:a.uid,token:{}}),denied);
  const data={uid:member.uid,amount:1000,operationId:randomUUID(),operatorSession:a.token.operatorSession};
  await assert.rejects(adjustUserBalance.run({auth:other,data}),denied);
  await assert.rejects(listPaymentRecovery.run({auth:other,data:{}}),denied);
  await assert.rejects(festivalDesk.run({auth:other,data:{action:'manage'}}),denied);
  assert.equal((await person(member).get()).get('balance'),0);
  const second = await invoke(b,'begin');
  const generator = new TOTP({secret:second.secret});
  const used = [-1,0,1].map(i=>generator.generate({timestamp:Date.now()+i*30000}));
  const wrong=['000000','111111','222222','333333'].find(x=>!used.includes(x));
  for(let i=0;i<5;i++) await assert.rejects(invoke(b,'verify',{code:wrong}),{code:'invalid-argument'});
  await assert.rejects(invoke(b,'verify',{code:generator.generate()}),{code:'resource-exhausted'});
  await factor(b).update({windowStart:0});
  await invoke(b,'verify',{code:generator.generate()});
  await requireOperatorProof(db,profile('deposit_checker'),b);
  await assert.rejects(invoke(b,'policy',{enabled:false,version:policy.version}),denied);
  await checkRules(t,db,a,other);
  await invoke(a,'policy',{enabled:false,version:policy.version});
  await requireOperatorProof(db,profile('admin1'),other);
  assert.equal((await invoke(b,'status')).required,false);
});

async function checkRules(t,db,auth,other) {
  const {initializeApp,deleteApp}=await import('firebase/app');
  const {getFirestore,connectFirestoreEmulator,doc,getDocFromServer,terminate}=await import('firebase/firestore');
  const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const path='reservation/council/settings/otp-fixture';
  await db.doc(path).set({test:true});
  t.after(()=>db.doc(path).delete());
  for(const user of [auth,other]){
    const app=initializeApp({projectId:process.env.GCLOUD_PROJECT,apiKey:'demo-only'},randomUUID());
    const client=getFirestore(app);
    connectFirestoreEmulator(client,host,Number(port),{mockUserToken:{...user.token,sub:user.uid}});
    t.after(async()=>{await terminate(client);await deleteApp(app);});
    const read=p=>getDocFromServer(doc(client,p));
    await assert.rejects(read('operatorFactors/'+user.uid),denied);
    await assert.rejects(read('operatorSessions/'+user.token.operatorSession),denied);
    if(user===auth) assert.equal((await read(path)).get('test'),true);
    else await assert.rejects(read(path),denied);
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {getDatabase} from 'firebase-admin/database';
import {getFirestore} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {windowRef,countFailure} from '../bank/error-window.js';
import {onCall} from '../bank/verified-call.js';
import {listActivityLogs,updateUserAccess} from '../bank/index.js';
import {recordIncident,notifyIncident,serviceFailure} from '../bank/incidents.js';
import {ticketPattern} from '../bank/bs-codes.js';

test('BS tickets, admin isolation, filters, KST, alert grouping',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const rt=getDatabase(),users=getFirestore().collection('users');
  const call=(incident,role='admin1')=>listActivityLogs.run({auth:{uid:'bs-'+role,token:{email_verified:true}},data:{incident}});
  for(const role of ['admin1','admin2','member']){
    await users.doc('bs-'+role).set({name:'test',role,status:'active'});
    t.after(()=>users.doc('bs-'+role).delete());
  }
  const failure=await serviceFailure('processOrderPayment',new HttpsError('unavailable','private',{reason:'existing'}),'member');
  assert.equal(failure.code,'unavailable');
  assert.equal(failure.details.reason,'existing');
  assert.equal(failure.details.bsCode,'PAY-90');
  const {ticket}=failure.details;
  assert.match(ticket,ticketPattern);
  const ref=rt.ref('audit/errors/entries/'+ticket);
  t.after(()=>ref.remove());
  const row=(await ref.get()).val();
  assert.equal(row.httpStatus,503);
  assert.equal(Date.parse(row.atKst),row.at);
  assert.match(row.atKst,/\+09:00$/);
  assert.ok(!JSON.stringify(row).includes('private'));
  for(const role of ['admin2','member'])await assert.rejects(call({action:'list',ticket},role),{code:'permission-denied'});
  await assert.rejects(call({action:'policy',muted:true}),{code:'permission-denied'});
  await assert.rejects(call({action:'list',ticket:'../'}),{code:'invalid-argument'});
  assert.equal((await call({action:'list',ticket})).rows[0].status,'open');
  await assert.rejects(call({action:'update',ticket:'AAAA-AAAA',status:'resolved'}),{code:'invalid-argument'});
  await call({action:'update',ticket,status:'resolved'});
  for(const filter of [{code:'PAY-90'},{status:'resolved'}]){
    const result=await call({action:'list',...filter});
    assert.ok(result.rows.find(r=>r.ticket===ticket).resolvedAt);
  }
  const messages=[];
  const notify=(key,value)=>notifyIncident(rt,key,value,msg=>messages.push(msg));
  t.after(()=>rt.ref('internal/errorNotices/PAY-90').remove());
  await notify(ticket,row);
  await notify(ticket,row);
  await notify('BBBB-CCCC',{...row,at:row.at+1});
  assert.equal(messages.length,1);
  assert.ok(messages[0].page.includes(ticket));
  await notify('BBBB-DDDD',{...row,at:row.at+300001});
  assert.equal(messages.length,2);
  const critical=await recordIncident('PAY-71','checkOperations',{external:true},rt);
  t.after(()=>rt.ref('audit/errors/entries/'+critical).remove());
  await notify(critical,(await rt.ref('audit/errors/entries/'+critical).get()).val());
  assert.equal(messages.length,2);
});

test('verified browser failures use a sliding ten minute window and manual admin recovery',async t=>{
  assert.equal(process.env.GCLOUD_PROJECT,'demo-festival-bank');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  const db=getFirestore(),uid='window-member',admin='window-admin',device='a'.repeat(32);
  const token={email_verified:true},auth={uid,token};
  const session=new HttpsError('permission-denied','session',{reason:'passkey_session_invalid'});
  const ref=db.doc('users/'+uid);
  for(const id of [uid,admin,'window-other','window-protected']){
    const user=db.doc('users/'+id);
    await user.set({role:id===admin?'admin1':'member',status:'active',rootProtected:id==='window-protected',balance:123});
    t.after(()=>user.delete());
    t.after(()=>windowRef(db,id).delete());
  }
  t.after(()=>db.doc('reservation/council/bankAccess/'+uid).delete());
  t.after(()=>db.doc('users/_directory/profileIds/'+uid).delete());
  const now=Date.now();
  assert.equal(await countFailure(null,device,session),false);
  assert.equal(await countFailure(auth,device,new HttpsError('permission-denied','expected')),false);
  assert.equal(await countFailure({uid:'window-protected',token},device,session),false);
  assert.equal((await windowRef(db,uid).get()).exists,false);
  await countFailure(auth,device,session,now-600000);
  await countFailure(auth,device,session,now-500000);
  await countFailure(auth,'b'.repeat(32),session,now);
  await countFailure({uid:'window-other',token},device,session,now);
  const endpoint=onCall({enforceAppCheck:true},request=>{
    assert.deepEqual(request.data,{});
    throw session;
  });
  await assert.rejects(endpoint.run({auth,data:{_bsBrowser:device}}),{code:'permission-denied'});
  assert.equal((await ref.get()).get('status'),'active');
  await countFailure(auth,device,session);
  assert.equal((await ref.get()).get('status'),'suspended');
  assert.equal((await ref.get()).get('balance'),123);
  assert.equal((await db.doc('reservation/council/bankAccess/'+uid).get()).get('unifiedAdmin'),false);
  const data={uid,role:'member',status:'active',expectedStatus:'suspended'};
  await assert.rejects(updateUserAccess.run({auth:{uid:'window-other',token},data}),{code:'permission-denied'});
  await updateUserAccess.run({auth:{uid:admin,token},data});
  assert.equal((await ref.get()).get('status'),'active');
  assert.equal((await windowRef(db,uid).get()).exists,false);
  await Promise.all([1,2,3].map(()=>countFailure(auth,device,session)));
  assert.equal((await ref.get()).get('status'),'suspended');
});

test('outages, contention, rate limits and PIN lockouts never suspend an account',async t=>{
  const db=getFirestore(),uid='window-outage',device='c'.repeat(32),auth={uid,token:{email_verified:true}};
  const ref=db.doc('users/'+uid);
  await ref.set({role:'member',status:'active'});
  t.after(()=>ref.delete());
  const failures=[...['resource-exhausted','unavailable','deadline-exceeded','internal'].map(code=>new HttpsError(code,'failure')),
    ...['PAY-90','PAY-41','EVT-30'].map(bsCode=>new HttpsError('internal','failure',{bsCode})),new Error('bug')];
  for(const error of failures) for(let i=0;i<3;i++) assert.equal(await countFailure(auth,device,error),false);
  assert.equal((await ref.get()).get('status'),'active');
  assert.equal((await windowRef(db,uid).get()).exists,false);
});

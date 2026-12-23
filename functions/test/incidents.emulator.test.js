import test from 'node:test';
import assert from 'node:assert/strict';
import {getDatabase} from 'firebase-admin/database';
import {getFirestore} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {listActivityLogs} from '../bank/index.js';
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {accountActionLink, deliverMail} from '../bank/account-mail.js';

const options={email:'student@example.test',link:'https://example.test/fixture',template:'test',loops:'local',zoho:'local',from:'portal@example.test'};
for (const [kind, mode] of [['verify','verifyEmail'], ['reset','resetPassword']]) {
  test(kind+' links carry only the action and intact code in the site fragment',()=>{
    const source = new URL('https://hs-bokseong.firebaseapp.com/__/auth/action');
    source.search = new URLSearchParams({mode, oobCode:'test+/=', apiKey:'ignored', continueUrl:'https://example.test'});
    const result = new URL(accountActionLink(kind,source));
    assert.equal(result.origin+result.pathname,'https://bokseong.github.io/bank/account-action.html');
    assert.equal(result.search,'');
    assert.deepEqual([...new URLSearchParams(result.hash.slice(1))],[['mode',mode],['oobCode','test+/=']]);
  });
}
test('incomplete or mismatched actions are never sent',()=>{
  assert.throws(()=>accountActionLink('verify','https://example.test/?mode=verifyEmail'), /unexpected_email_action/);
  assert.throws(()=>accountActionLink('reset','https://example.test/?mode=verifyEmail&oobCode=fixture'), /unexpected_email_action/);
});
for (const kind of ['verify','reset']) {
  test(kind+' uses its published variable and keeps the recipient out of the audience',async()=>{
    const calls=[];
    const provider=await deliverMail({...options,kind},async(url,req)=>{
      calls.push(url);
      const data=JSON.parse(req.body);
      assert.deepEqual(data.dataVariables,kind==='verify'?{verificationLink:options.link}:{resetLink:options.link});
      assert.equal(data.addToAudience,false);
      return Response.json({success:true});
    });
    assert.equal(provider,'loops');
    assert.equal(calls.length,1);
  });
  test(kind+' falls back to Zoho with the original action link',async()=>{
    let calls=0;
    assert.equal(await deliverMail({...options,kind},async(url,req)=>{
      if (++calls===1) return new Response(null,{status:503});
      assert.equal(url,'https://cpaas.zoho.com/v1.1/email/template');
      const payload=JSON.parse(req.body);
      assert.equal(payload.from.name,'순천복성고 학생회');
      assert.equal(payload.template_alias,kind==='verify'?'bokseong-email-verification':'bokseong-password-reset');
      assert.deepEqual(payload.merge_info,kind==='verify'?{verificationLink:options.link}:{resetLink:options.link});
      return Response.json({message:'OK'});
    }),'zoho');
    assert.equal(calls,2);
  });
}
test('reports a double failure without including provider response content',async()=>{
  await assert.rejects(deliverMail({...options,kind:'verify'},async()=>new Response(null,{status:500})),/mail_delivery_failed/);
});

for (const status of [403, 429]) {
  test('reset sends once through Zoho when Loops declines with HTTP '+status, async()=>{
    const calls = [];
    const provider = await deliverMail({...options, kind:'reset'}, async (url, req)=>{
      calls.push(url);
      const payload = JSON.parse(req.body);
      if (url === 'https://app.loops.so/api/v1/transactional') {
        assert.deepEqual(payload.dataVariables, {resetLink:options.link});
        return Response.json({success:false}, {status});
      }
      assert.equal(payload.template_alias, 'bokseong-password-reset');
      assert.deepEqual(payload.merge_info, {resetLink:options.link});
      assert.deepEqual(payload.to, [{email_address:{address:options.email}}]);
      return Response.json({message:'OK'});
    });
    assert.equal(provider, 'zoho');
    assert.deepEqual(calls, [
      'https://app.loops.so/api/v1/transactional',
      'https://cpaas.zoho.com/v1.1/email/template'
    ]);
  });
}

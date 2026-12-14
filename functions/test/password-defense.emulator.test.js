import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPassword } from '../bank/password-defense.js';

const credentials = {getAccessToken: async () => ({access_token:'test-token'})};
const request = {
  lookupHashPrefix: Buffer.from([1,2,3,64]).toString('base64'),
  encryptedUserCredentialsHash: Buffer.alloc(33,2).toString('base64')
};
const reply = {
  reencryptedUserCredentialsHash: Buffer.alloc(33,3).toString('base64'),
  encryptedLeakMatchPrefixes: [Buffer.alloc(14,9).toString('base64')]
};

test('relay sends only the two protocol fields to Google and filters its reply', async () => {
  let sent;
  const result = await assessPassword(request,'demo-test',credentials, async (url, options) => {
    sent = {url, options};
    return {ok:true, json:async () => ({name:'private',privatePasswordLeakVerification:{...reply,...request}})};
  });
  assert.equal(sent.url, 'https://recaptchaenterprise.googleapis.com/v1/projects/demo-test/assessments');
  assert.equal(sent.options.headers.Authorization,'Bearer test-token');
  assert.deepEqual(JSON.parse(sent.options.body),{privatePasswordLeakVerification:request});
  assert.deepEqual(result,reply);
});

test('reject extra fields, plaintext and malformed inputs before fetching a token', async () => {
  let called = false;
  for (const data of [null, {}, {...request, email:'test@example.invalid'}, {...request, password:'fake'},
    {...request, lookupHashPrefix:'AAAAAQ=='}, {...request, encryptedUserCredentialsHash:'bad'}]) {
    await assert.rejects(assessPassword(data,'demo-test',{getAccessToken(){ called = true; }}),{code:'invalid-argument'});
  }
  assert.equal(called,false);
});

test('upstream errors never return a safe verdict or surface upstream details', async () => {
  for (const mock of [async()=>{throw Error('private');}, async()=>({ok:false}),
    async()=>({ok:true,json:async()=>({privatePasswordLeakVerification:{...reply,encryptedLeakMatchPrefixes:['!']}})})]) {
    await assert.rejects(assessPassword(request,'demo-test',credentials,mock),
      err => err.code === 'unavailable' && !err.message.includes('private'));
  }
});

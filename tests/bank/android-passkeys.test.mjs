import test from 'node:test';
import assert from 'node:assert/strict';
import {association} from '../../scripts/accounts/android-passkeys.mjs';
import {readFileSync} from 'node:fs';

test('release build, Android asset links and server use one pinned public certificate',()=>{
  const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  const links=JSON.parse(read('collector-flutter/assetlinks.json'));
  const fingerprint=links[0].target.sha256_cert_fingerprints[0];
  const {origin,statements}=association(fingerprint);
  assert.deepEqual(links,statements);
  assert.ok(read('functions/bank/passkeys.js').includes(origin));
  const gradle=read('collector-flutter/android/app/build.gradle.kts');
  assert.ok(gradle.includes(fingerprint));
  assert.doesNotMatch(gradle,/signingConfigs.getByName\("debug"\)/);
  const xml=read('collector-flutter/android/app/src/main/res/values/asset_statements.xml');
  assert.ok(xml.includes('https://bokseong.github.io/.well-known/assetlinks.json'));
});

test('Android origin and credential sharing use the same certificate and exact package',()=>{
  const bytes=Buffer.from(Array.from({length:32},(_,i)=>i));
  const {origin,statements}=association(bytes.toString('hex'));
  assert.equal(origin,'android:apk-key-hash:'+bytes.toString('base64url'));
  assert.equal(statements[0].target.package_name,'kr.hsbokseong.bank_collector');
  assert.equal(association(statements[0].target.sha256_cert_fingerprints[0]).origin,origin);
  assert.throws(()=>association('unsigned'));
});

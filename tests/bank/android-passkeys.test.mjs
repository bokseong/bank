import test from 'node:test';
import assert from 'node:assert/strict';
import {association} from '../../scripts/accounts/android-passkeys.mjs';

test('Android origin and credential sharing use the same certificate and exact package',()=>{
  const bytes=Buffer.from(Array.from({length:32},(_,i)=>i));
  const {origin,statements}=association(bytes.toString('hex'));
  assert.equal(origin,'android:apk-key-hash:'+bytes.toString('base64url'));
  assert.equal(statements[0].target.package_name,'kr.hsbokseong.bank_collector');
  assert.equal(association(statements[0].target.sha256_cert_fingerprints[0]).origin,origin);
  assert.throws(()=>association('unsigned'));
});

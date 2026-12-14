// Input is the public SHA-256 signing certificate fingerprint of the APK
// (apksigner verify --print-certs). Never provide a keystore or signing key.
// Save stdout at https://bokseong.github.io/.well-known/assetlinks.json,
// merging with existing statements. Compare the derived origin with functions/bank/passkeys.js.
import {pathToFileURL} from 'node:url';

export function association(fingerprint) {
  const hex=fingerprint.trim().replaceAll(':','').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) throw Error('Expected a SHA-256 certificate fingerprint.');
  return {
    origin:'android:apk-key-hash:'+Buffer.from(hex,'hex').toString('base64url'),
    statements:[{
      relation:['delegate_permission/common.get_login_creds'],
      target:{namespace:'android_app',package_name:'kr.hsbokseong.bank_collector',
        sha256_cert_fingerprints:[hex.match(/../g).join(':')]}
    }]
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config=association(process.argv[2] || '');
  console.log(JSON.stringify(config.statements,null,2));
  console.error('Expected Android origin: '+config.origin);
}

import { PasswordCheckVerification } from 'recaptcha-password-check-helpers';

const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
let verification;

self.onmessage = async ({data}) => {
  try {
    if (!verification) {
      verification = await PasswordCheckVerification.create(data.email, data.password);
      self.postMessage({
        lookupHashPrefix: encode(verification.getLookupHashPrefix()),
        encryptedUserCredentialsHash: encode(verification.getEncryptedUserCredentialsHash())
      });
      return;
    }
    const reencrypted = decode(data.reencryptedUserCredentialsHash);
    const prefixes = data.encryptedLeakMatchPrefixes.map(decode);
    if (reencrypted.length !== 33 || prefixes.some(p => !p.length || p.length > 32)) throw new Error();
    const result = verification.verify(reencrypted, prefixes);
    self.postMessage({leaked: result.areCredentialsLeaked()});
  } catch {
    self.postMessage({failed: true});
  }
};

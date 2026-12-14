import { HttpsError } from 'firebase-functions/v2/https';

function bytes(text, min, max = min) {
  if (typeof text !== 'string' || text.length > 4 * Math.ceil(max / 3)) return null;
  const b = Buffer.from(text, 'base64');
  return b.length >= min && b.length <= max && b.toString('base64') === text ? b : null;
}

function point(text) {
  const b = bytes(text, 33);
  return b && (b[0] === 2 || b[0] === 3);
}

// Only the two blinded protocol fields are relayed. Never log assessment data.
export async function assessPassword(data, project, credential, send = fetch) {
  const prefix = bytes(data?.lookupHashPrefix, 4);
  if (!prefix || (prefix[3] & 63) || !point(data.encryptedUserCredentialsHash) || Object.keys(data).length !== 2)
    throw new HttpsError('invalid-argument', '보안 검사 형식을 확인하세요.');
  try {
    const {access_token: token} = await credential.getAccessToken();
    if (!token || !project) throw new Error();
    const response = await send(
      'https://recaptchaenterprise.googleapis.com/v1/projects/' + encodeURIComponent(project) + '/assessments',
      {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({privatePasswordLeakVerification:{
          lookupHashPrefix:data.lookupHashPrefix,
          encryptedUserCredentialsHash:data.encryptedUserCredentialsHash
        }})
      });
    if (!response.ok) throw new Error();
    const check = (await response.json()).privatePasswordLeakVerification;
    const encrypted = check.reencryptedUserCredentialsHash;
    const prefixes = check.encryptedLeakMatchPrefixes;
    if (!point(encrypted) || !Array.isArray(prefixes) || !prefixes.every(p=>bytes(p,1,32))) throw new Error();
    return {reencryptedUserCredentialsHash:encrypted, encryptedLeakMatchPrefixes:prefixes};
  } catch {
    throw new HttpsError('unavailable', '비밀번호 유출 여부를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.');
  }
}

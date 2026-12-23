import { onCall as callable, HttpsError } from 'firebase-functions/v2/https';

// Anonymous endpoints keep their own access checks. Never accept an unverified member session.
export function onCall(options, handler) {
  return callable(options, async (request, response) => {
    if (request.auth && request.auth.token?.email_verified !== true) {
      throw new HttpsError('permission-denied', '이메일 인증 후 이용해 주세요.',{bsCode:'SEC-10'});
    }
    return handler(request, response);
  });
}

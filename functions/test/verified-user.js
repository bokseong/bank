import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createUserWithEmailAndPassword, sendEmailVerification, applyActionCode } from 'firebase/auth';

export async function verifiedUser(auth) {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host, /^(localhost|127\.0\.0\.1):\d+$/);
  assert.equal(auth.app.options.projectId, 'demo-festival-bank');
  const email = randomUUID() + '@example.test';
  const { user } = await createUserWithEmailAndPassword(auth, email, randomUUID());
  assert.equal((await user.getIdTokenResult()).claims.email_verified, false);
  await sendEmailVerification(user);
  const { oobCodes } = await (await fetch('http://' + host + '/emulator/v1/projects/demo-festival-bank/oobCodes')).json();
  await applyActionCode(auth, oobCodes.find(item => item.email === email).oobCode);
  await user.reload();
  assert.equal((await user.getIdTokenResult(true)).claims.email_verified, true);
  return { user };
}

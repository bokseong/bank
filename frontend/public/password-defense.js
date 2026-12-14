// Shared by the bank and the standalone reservation pages.
// Only the two blinded fields may leave the device during this check.
export async function checkPassword(functions, httpsCallable, email, password) {
  let worker, timer, leaked;
  try {
    const base = location.pathname.startsWith('/bank/preview/') ? '/bank/preview/' : '/bank/';
    worker = new Worker(base + 'password-check.worker.js');
    leaked = await new Promise((resolve, reject) => {
      timer = setTimeout(reject, 18000);
      let sent = false;
      worker.onerror = event => { event.preventDefault(); reject(); };
      worker.onmessageerror = () => reject();
      worker.onmessage = async ({data}) => {
        try {
          if (data.failed) return reject();
          if (sent) return typeof data.leaked === 'boolean' ? resolve(data.leaked) : reject();
          sent = true;
          const call = httpsCallable(functions, 'checkPasswordExposure', {
            limitedUseAppCheckTokens: true, timeout: 12000
          });
          const response = await call({
            lookupHashPrefix: data.lookupHashPrefix,
            encryptedUserCredentialsHash: data.encryptedUserCredentialsHash
          });
          worker.postMessage(response.data);
        } catch { reject(); }
      };
      worker.postMessage({email, password});
    });
  } catch {
    // Never let an upstream error trigger the login form's automatic registration.
    throw new Error('비밀번호 유출 여부를 확인할 수 없어 인증을 중단했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
  if (leaked) throw new Error('유출된 이메일과 비밀번호 조합입니다. 가입과 로그인을 차단했습니다. 다른 비밀번호를 사용하거나 복성페이 홈에서 비밀번호를 재설정해 주세요.');
}

export async function staffPasswordLogin(auth, functions, httpsCallable, signIn, emailField, passwordField) {
  if (passwordField.disabled) return;
  const email = emailField.value.trim();
  const password = passwordField.value;
  passwordField.disabled = true;
  try {
    await checkPassword(functions, httpsCallable, email, password);
    await signIn(auth, email, password);
  } finally {
    passwordField.value = '';
    passwordField.disabled = false;
  }
}

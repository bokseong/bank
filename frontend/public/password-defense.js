// Shared by the bank and the standalone reservation pages.
// Only the two blinded fields may leave the device during this check.
export function createPasswordWorker() {
  const base = location.pathname.startsWith('/bank/preview/') ? '/bank/preview/' : '/bank/';
  return new Worker(base + 'password-check.worker.js');
}

export async function checkPassword(functions, httpsCallable, email, password, worker) {
  let timer, leaked, timedOut=false;
  try {
    worker ??= createPasswordWorker();
    leaked = await new Promise((resolve, reject) => {
      timer = setTimeout(() => { timedOut=true; reject(); }, 18000);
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
        } catch (error) { reject(error); }
      };
      worker.postMessage({email, password});
    });
  } catch (error) {
    // Never let an upstream error trigger the login form's automatic registration.
    const failed = new Error('비밀번호 유출 여부를 확인할 수 없어 인증을 중단했습니다. 잠시 후 다시 시도해 주세요.');
    if (String(error?.code || '').startsWith('appCheck/')) failed.code=error.code;
    else failed.bsCode=timedOut || error?.code==='functions/deadline-exceeded' ? 'SEC-23' : 'SEC-21';
    throw failed;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
  if (leaked && functions?.app) {
    try { await reportExposure(functions.app.options,email,password); }
    catch {
      throw Object.assign(new Error('유출된 이메일과 비밀번호 조합입니다. 패스키 차단 여부는 확인되지 않았습니다. 기존 계정이라면 비밀번호를 재설정하세요.'),{bsCode:'SEC-22'});
    }
  }
  if (leaked) throw Object.assign(new Error('유출된 이메일과 비밀번호 조합입니다. 가입과 로그인을 차단했습니다. 다른 비밀번호를 사용하거나 복성페이 홈에서 비밀번호를 재설정해 주세요.'),{bsCode:'SEC-22'});
}

// A separate memory-only Firebase session confirms the current password.
// It never signs the bank UI in or sends plaintext to our functions.
async function reportExposure(options,email,password) {
  const [app,check,auth,https] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/13.2.0/firebase-app-check.js'),
    import('https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js')
  ]);
  const isolated=app.initializeApp(options,'exposure-'+crypto.randomUUID());
  let session;
  try {
    check.initializeAppCheck(isolated,{provider:new check.ReCaptchaEnterpriseProvider('6LeTORYuAAAAAMvEjJ8cbklms8rWzp9TTzJXnS1d')});
    session=auth.initializeAuth(isolated,{persistence:auth.inMemoryPersistence});
    await auth.signInWithEmailAndPassword(session,email,password);
    const fn=https.getFunctions(isolated,'asia-northeast3');
    await https.httpsCallable(fn,'accountPasskey',{limitedUseAppCheckTokens:true})({action:'exposure'});
  } finally {
    try { if (session) await auth.signOut(session); } finally { await app.deleteApp(isolated); }
  }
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

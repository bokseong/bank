const button = document.getElementById('switch-account');
const message = document.getElementById('switch-error');

button.addEventListener('click', async () => {
  button.disabled = true;
  message.hidden = true;
  try {
    const [{ auth }, { signOut }, { storeWaitNotificationOwner }] = await Promise.all([
      import('./firebase'), import('firebase/auth'), import('./app/waitNotificationOwner')
    ]);
    await auth.authStateReady();
    if (auth.currentUser) {
      await signOut(auth);
      await storeWaitNotificationOwner(null).catch(() => {});
    }
    location.replace('./index.html');
  } catch {
    message.textContent = '로그인 화면으로 이동하지 못했습니다. 다시 시도해 주세요.';
    message.hidden = false;
    button.disabled = false;
  }
});

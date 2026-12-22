import about from '../about.html?raw';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { auth } from './firebase';
import { profileAccess } from '../public/profile-access.js';

document.getElementById('contact-links').innerHTML = about.split('<template id="site-contact-content">')[1].split('</template>')[0];
const button = document.getElementById('switch-account');
const message = document.getElementById('switch-error');
const status = document.getElementById('recovery-status');
let stopAuth, stopProfile, generation = 0;

function showStatus(text) {
  status.textContent = text;
  status.hidden = false;
}

function stopWatching() {
  generation++;
  stopProfile?.();
  stopProfile = undefined;
  stopAuth?.();
  stopAuth = undefined;
}

function watchAccess() {
  if (stopAuth) return;
  stopAuth = onAuthStateChanged(auth, async user => {
    const current = ++generation;
    stopProfile?.();
    stopProfile = undefined;
    if (!user?.emailVerified) {
      document.body.hidden = true;
      location.replace('./index.html');
      return;
    }
    document.body.hidden = false;
    button.textContent = '다른 계정으로 로그인';
    showStatus('정지가 해제되면 자동으로 홈으로 이동합니다.');
    const sameSession = () => current === generation && auth.currentUser?.uid === user.uid;
    const onError = () => {
      if (sameSession()) showStatus('계정 상태를 확인하지 못했습니다. 연결을 확인한 뒤 새로고침해 주세요.');
    };
    try {
      const sdk = await import('./firestoreClient');
      if (!sameSession()) return;
      stopProfile = profileAccess(sdk.db, user.uid, sdk).watch(snapshot => {
        const profile = snapshot.data();
        if (!sameSession() || snapshot.metadata?.fromCache || snapshot.metadata?.hasPendingWrites ||
            profile?.status !== 'active' || profile.withdrawalId || profile.systemMerchant ||
            (profile.uid ?? snapshot.id) !== user.uid) return;
        stopWatching();
        location.replace('./index.html');
      }, onError);
    } catch {
      onError();
    }
  });
}

watchAccess();
window.addEventListener('pagehide', stopWatching);
window.addEventListener('pageshow', watchAccess);

button.addEventListener('click', async () => {
  button.disabled = true;
  message.hidden = true;
  stopWatching();
  try {
    await auth.authStateReady();
    if (auth.currentUser) {
      const { storeWaitNotificationOwner } = await import('./app/waitNotificationOwner');
      await signOut(auth);
      await storeWaitNotificationOwner(null).catch(() => {});
    }
    location.replace('./index.html');
  } catch {
    message.textContent = '로그인 화면으로 이동하지 못했습니다. 다시 시도해 주세요.';
    message.hidden = false;
    button.disabled = false;
    watchAccess();
  }
});

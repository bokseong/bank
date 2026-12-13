import { app } from './firebase.js?v=20261213-session';
import { signOut, initializeAuth, browserSessionPersistence, browserPopupRedirectResolver } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

// 직원·관리자 화면에서만 필요한 Firebase 제품을 지연 분리합니다.
export const auth = initializeAuth(app, {
  persistence: browserSessionPersistence,
  popupRedirectResolver: browserPopupRedirectResolver
});
export const db = getFirestore(app);

export async function signOutReservation() {
  // Clear this account's notification marker before the auth observer navigates.
  const uid = auth.currentUser?.uid;
  if (uid && 'caches' in window) {
    try {
      const cache = await caches.open('festival-wait-owner');
      const key = new URL('../wait-notification-account', location.href);
      const owner = await cache.match(key);
      if (await owner?.text() === uid) await cache.delete(key);
    } catch { /* Private browsing may not expose Cache Storage. */ }
  }
  if (auth.currentUser?.uid === uid) await signOut(auth);
}

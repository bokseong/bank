import { recordAppCheck } from '../../app-check-log.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import { initializeAppCheck, onTokenChanged, ReCaptchaEnterpriseProvider, getToken } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app-check.js';
import { getFunctions } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';

// Firebase Console > 프로젝트 설정 > 내 앱 > SDK 설정 및 구성에서 복사한 값을 입력하세요.
// 복성페이와 같은 Firebase 프로젝트를 사용합니다.
export const firebaseConfig = {
  apiKey: 'AIzaSyCRa76LiXlBo2KG-lOFV32RVSVHm0L56uQ',
  authDomain: 'hs-bokseong.firebaseapp.com',
  projectId: 'hs-bokseong',
  storageBucket: 'hs-bokseong.firebasestorage.app',
  messagingSenderId: '923295250107',
  appId: '1:923295250107:web:43ec7bbeefd7cc564cdb9e',
  measurementId: 'G-H56C0TJGFM'
};

// App Check를 사용할 때 Firebase Console에서 발급한 reCAPTCHA Enterprise 사이트 키를 입력하세요.
// 빈 문자열이면 App Check 초기화를 건너뜁니다.
export const recaptchaEnterpriseSiteKey = '6LeTORYuAAAAAMvEjJ8cbklms8rWzp9TTzJXnS1d';
export const webPushCertificateKey = '';

export const app = initializeApp(firebaseConfig);
export const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(recaptchaEnterpriseSiteKey),
  isTokenAutoRefreshEnabled: true
});
onTokenChanged(appCheck, () => {}, error => recordAppCheck(error));
// Share concurrent reads only. Firebase manages token expiry and retry throttling.
let inFlight;
export function ensureAppCheck(forceRefresh = false) {
  if (!inFlight || forceRefresh) {
    const request = getToken(appCheck, forceRefresh).finally(() => {
      if (inFlight === request) inFlight = undefined;
    });
    inFlight = request;
  }
  return inFlight;
}
export const functions = getFunctions(app, 'asia-northeast3');

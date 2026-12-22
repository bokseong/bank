import { recordAppCheck } from '../public/app-check-log.js';
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, onTokenChanged, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { browserPopupRedirectResolver, browserSessionPersistence, initializeAuth } from 'firebase/auth';
import { getFunctions } from 'firebase/functions';

const firebaseConfig={apiKey:'AIzaSyCRa76LiXlBo2KG-lOFV32RVSVHm0L56uQ',authDomain:'hs-bokseong.firebaseapp.com',projectId:'hs-bokseong',messagingSenderId:'923295250107',appId:'1:923295250107:web:43ec7bbeefd7cc564cdb9e',measurementId:'G-H56C0TJGFM'};
export const app=initializeApp(firebaseConfig);
// The Enterprise site key is public by design. Do not put the provider secret in this client code.
export const appCheck=initializeAppCheck(app,{
  provider:new ReCaptchaEnterpriseProvider('6LeTORYuAAAAAMvEjJ8cbklms8rWzp9TTzJXnS1d'),
  isTokenAutoRefreshEnabled:true,
});
onTokenChanged(appCheck, () => {}, error => recordAppCheck(error));
// Keep authentication only for the current browser session; closing the browser requires login again.
export const auth=initializeAuth(app,{persistence:browserSessionPersistence,popupRedirectResolver:browserPopupRedirectResolver});
export const functions=getFunctions(app, 'asia-northeast3');
// Analytics is not needed for the first render; load it after the page is up.
function startAnalytics() {
  import('firebase/analytics').then(({getAnalytics,isSupported})=>isSupported().then(ok=>ok&&getAnalytics(app))).catch(()=>{});
}
function scheduleAnalytics() {
  if (window.requestIdleCallback) window.requestIdleCallback(startAnalytics, {timeout:3000});
  else setTimeout(startAnalytics, 1000);
}
if (!location.pathname.endsWith('/account-action.html')) {
  if (document.readyState === 'complete') scheduleAnalytics();
  else window.addEventListener('load', scheduleAnalytics, {once:true});
}

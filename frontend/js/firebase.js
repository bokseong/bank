import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { browserPopupRedirectResolver, browserSessionPersistence, initializeAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

const firebaseConfig={apiKey:'AIzaSyCRa76LiXlBo2KG-lOFV32RVSVHm0L56uQ',authDomain:'hs-bokseong.firebaseapp.com',projectId:'hs-bokseong',databaseURL:'https://hs-bokseong-default-rtdb.asia-southeast1.firebasedatabase.app',messagingSenderId:'923295250107',appId:'1:923295250107:web:43ec7bbeefd7cc564cdb9e',measurementId:'G-H56C0TJGFM'};
export const app=initializeApp(firebaseConfig);
// The Enterprise site key is public by design. Do not put the provider secret in this client code.
export const appCheck=initializeAppCheck(app,{
  provider:new ReCaptchaEnterpriseProvider('6LeTORYuAAAAAMvEjJ8cbklms8rWzp9TTzJXnS1d'),
  isTokenAutoRefreshEnabled:true,
});
// Keep authentication only for the current browser session; closing the browser requires login again.
export const auth=initializeAuth(app,{persistence:browserSessionPersistence,popupRedirectResolver:browserPopupRedirectResolver});
export const db=getFirestore(app);
// Realtime Database is only used for operational logs, so load its SDK on first use.
let rtdbPromise;
export const getRtdb=()=>(rtdbPromise??=import('firebase/database').then(({getDatabase})=>getDatabase(app)));
export const functions=getFunctions(app, 'asia-northeast3');
// Analytics is not needed for the first render; load it after the page is up.
import('firebase/analytics').then(({getAnalytics,isSupported})=>isSupported().then(ok=>ok&&getAnalytics(app))).catch(()=>{});

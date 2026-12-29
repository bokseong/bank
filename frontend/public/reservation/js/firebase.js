import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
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

export const webPushCertificateKey = '';

export const app = initializeApp(firebaseConfig);
export const functions = getFunctions(app, 'asia-northeast3');

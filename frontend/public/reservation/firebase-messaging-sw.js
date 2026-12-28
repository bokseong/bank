importScripts('https://www.gstatic.com/firebasejs/13.2.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/13.2.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyCRa76LiXlBo2KG-lOFV32RVSVHm0L56uQ',
  authDomain: 'hs-bokseong.firebaseapp.com',
  projectId: 'hs-bokseong',
  storageBucket: 'hs-bokseong.firebasestorage.app',
  messagingSenderId: '923295250107',
  appId: '1:923295250107:web:43ec7bbeefd7cc564cdb9e'
});

const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || '복성고 학생회 먹거리 부스 · 조리 완료';
  const options = {
    icon: new URL('../icons/app-icon-192.png', self.location.href).href,
    badge: new URL('../icons/notification-badge.png', self.location.href).href,
    body: payload.notification?.body || '음식이 준비됐어요. 지금 받아 주세요.',
    data: { link: payload.fcmOptions?.link || payload.data?.link || 'https://bokseong.github.io/bank/reservation/' },
    tag: payload.data?.reservationId || 'bokseong-reservation-ready'
  };
  return self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.link || 'https://bokseong.github.io/bank/reservation/'));
});

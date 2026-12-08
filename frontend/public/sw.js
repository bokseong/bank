self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
// 인증·거래 정보가 오래된 캐시에 남지 않도록 모든 요청을 네트워크에서 가져온다.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;
  event.respondWith(fetch(event.request));
});

self.addEventListener('push', event => {
  if (!event.data) return;
  const {uid, booth, ahead, tag, batchReminder} = event.data.json();
  if (!Number.isSafeInteger(ahead) || ahead < 0) return;
  event.waitUntil((async()=>{
    const cache=await caches.open('festival-wait-owner');
    const account=await cache.match(new URL('wait-notification-account',self.registration.scope));
    if (!uid || (await account?.text())!==uid) return;
    await self.registration.showNotification(String(booth), {
    body: ahead === 0 ? '내 차례입니다.' : '앞에 '+ahead+'팀이 남았습니다.' + (batchReminder ? ' 입장을 준비해 주세요.' : ''),
    tag, data: {wait:true}
    });
  })());
});
self.addEventListener('notificationclick', event => {
  if (!event.notification.data?.wait) return;
  event.notification.close();
  const url = new URL('reservations.html',self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({type:'window'}).then(windows => {
    const existing=windows.find(client=>client.url===url);
    return existing ? existing.focus() : self.clients.openWindow(url);
  }));
});

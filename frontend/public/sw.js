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
  const {uid, booth, ahead, tag, status, number, refund, operations, kind, boothDeparture, topupExpired, deadline, topupNotice, review, personal, page, title, body} = event.data.json();
  const statusBody = {preparing:'예약이 접수되어 준비 중입니다.', ready:'준비가 완료되었습니다. 부스에서 수령해 주세요.', picked_up:'수령이 완료되었습니다.'}[status];
  if (topupNotice && !review && (!Number.isFinite(deadline) || Date.now()>=deadline)) return;
  if (!personal && !topupNotice && !topupExpired && !operations && !refund && !statusBody && (!Number.isSafeInteger(ahead) || ahead < 0)) return;
  event.waitUntil((async()=>{
    const cache=await caches.open('festival-wait-owner');
    const account=await cache.match(new URL('wait-notification-account',self.registration.scope));
    if (!uid || (await account?.text())!==uid) return;
    const time = topupExpired && Number.isFinite(deadline) ? new Date(deadline).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : '';
    await self.registration.showNotification(personal || topupNotice ? title : topupExpired ? '복성페이 입금 기한 만료' : operations ? '복성페이 운영 알림' : String(booth), {
      body: personal || topupNotice ? body : topupExpired ? time+'에 입금 기한이 끝났습니다. 이전 안내 금액으로 송금하지 마세요.' : boothDeparture ? '부스 대표가 탈퇴했습니다. 담당자 배정을 확인하세요.' : operations && kind && body ? body : operations ? '거래 점검 항목이 있습니다. 관리자 화면에서 확인하세요.' : refund ? '새 환불 요청이 있습니다. 부스 관리에서 확인해 주세요.' : statusBody ? (typeof number==='number' ? number+'번' : number)+' · '+statusBody : ahead === 0 ? '내 차례입니다.' : '앞에 '+ahead+'팀이 남았습니다.',
      icon: new URL('icons/app-icon-192.png', self.registration.scope).href,
      badge: new URL('icons/notification-badge.png', self.registration.scope).href,
      tag, data: {wait:true,page:personal||kind==='incident'||kind==='banner'?page:null,topupExpired:!!topupExpired || !!topupNotice,refund:!!refund,operations:!!operations,kind,boothDeparture:!!boothDeparture}
    });
  })());
});
self.addEventListener('notificationclick', event => {
  if (!event.notification.data?.wait) return;
  event.notification.close();
  const page=event.notification.data.page;
  const direct=/^admin\.html\?ticket=[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}#errors$/.test(page) || ['history.html','reservations.html','booth.html#banner','admin.html#banners'].includes(page) || /^booth-management\.html\?booth=[\w-]{1,128}#refunds$/.test(page);
  const url = new URL(direct ? page : event.notification.data.topupExpired ? 'topup.html' : event.notification.data.boothDeparture ? 'admin.html#booths' : ['review','late'].includes(event.notification.data.kind) ? 'deposit.html?review=new' : ['online','offline'].includes(event.notification.data.kind) ? 'admin.html#collector' : event.notification.data.operations ? 'admin.html#recovery' : event.notification.data.refund ? 'booth-management.html' : 'reservations.html',self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({type:'window'}).then(windows => {
    const existing=windows.find(client=>client.url===url);
    return existing ? existing.focus() : self.clients.openWindow(url);
  }));
});

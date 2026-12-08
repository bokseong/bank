import { base } from './shared';

let pending = Promise.resolve();

export function storeWaitNotificationOwner(uid) {
  const key = new URL('wait-notification-account', new URL(base, location.origin));
  pending = pending.catch(() => {}).then(async () => {
    const cache = await caches.open('festival-wait-owner');
    await cache.put(key, new Response(uid || ''));
  });
  return pending;
}

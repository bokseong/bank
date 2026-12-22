// A subscription remains bound to the VAPID key used at registration.
export async function ensurePushSubscription(manager, key) {
  const existing = await manager.getSubscription();
  if (existing) {
    const original = existing.options?.applicationServerKey;
    if (!original) return existing;
    const bytes = new Uint8Array(original);
    if (bytes.length === key.length && bytes.every((value,i)=>value === key[i])) return existing;
    await existing.unsubscribe();
  }
  return manager.subscribe({userVisibleOnly:true, applicationServerKey:key});
}

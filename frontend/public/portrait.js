// Installed apps also request portrait in the manifest. Browsers may require
// fullscreen for this API. Never force fullscreen or interfere with WebAuthn.
(() => {
  const orientation = window.screen?.orientation;
  if (!window.matchMedia('(pointer: coarse)').matches || typeof orientation?.lock !== 'function') return;
  async function lockPortrait() {
    if (document.hidden) return;
    try { await orientation.lock('portrait-primary'); }
    catch { /* Unsupported in this browsing context. Keep the page usable. */ }
  }
  window.addEventListener('pageshow', lockPortrait);
  document.addEventListener('fullscreenchange', lockPortrait);
  document.addEventListener('visibilitychange', lockPortrait);
})();

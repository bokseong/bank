// Request a native orientation lock without forcing fullscreen or rotating the DOM.
(() => {
  const orientation = screen.orientation;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (!matchMedia('(pointer: coarse)').matches && !(standalone && navigator.maxTouchPoints > 0)) return;

  const root = document.documentElement;
  const landscape = () => orientation?.type
    ? orientation.type.startsWith('landscape')
    : screen.width > screen.height;
  let notice, timer, revision = 0, dismissed = false, entering = false;

  function hide() {
    notice?.remove();
    notice = null;
  }

  function fallback(allowFullscreen) {
    if (!standalone || document.hidden || !landscape() || dismissed) return;
    hide();
    const canEnter = allowFullscreen && !document.fullscreenElement &&
      document.fullscreenEnabled && typeof root.requestFullscreen === 'function' &&
      typeof orientation?.lock === 'function';
    notice = document.createElement('aside');
    notice.className = 'portrait-notice';
    notice.setAttribute('role','status');
    const text = document.createElement('span');
    text.textContent = canEnter
      ? '세로 고정이 풀렸습니다. 전체 화면에서 다시 시도할 수 있어요.'
      : '휴대폰을 세로로 든 뒤 빠른 설정에서 자동 회전을 꺼 주세요.';
    notice.append(text);
    if (canEnter) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '전체 화면으로 세로 고정';
      button.onclick = async () => {
        if (entering) return;
        entering = true;
        button.disabled = true;
        try {
          // Must run in the original tap, before any other asynchronous work.
          await root.requestFullscreen();
        } catch {
          fallback(false);
          return;
        } finally { entering = false; }
        await lock();
      };
      notice.append(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '닫기';
    close.onclick = () => { dismissed = true; hide(); };
    notice.append(close);
    document.body.append(notice);
  }

  async function lock() {
    clearTimeout(timer);
    const id = ++revision;
    if (document.hidden || entering) return;
    if (!landscape()) hide();
    if (typeof orientation?.lock !== 'function') return fallback(false);
    for (const direction of ['portrait', 'portrait-primary']) {
      try {
        await orientation.lock(direction);
        if (id !== revision) return;
        hide();
        // Some browsers resolve before the rotation animation finishes.
        timer = setTimeout(() => { if (id === revision && landscape()) fallback(true); }, 800);
        return;
      } catch {
        if (id !== revision) return;
      }
    }
    fallback(true);
  }

  function retry() {
    if (entering) return;
    ++revision;
    clearTimeout(timer);
    if (!landscape()) { dismissed = false; hide(); }
    if (!document.hidden) timer = setTimeout(lock, 150);
  }

  window.addEventListener('pageshow', retry);
  window.addEventListener('orientationchange', retry);
  orientation?.addEventListener?.('change', retry);
  document.addEventListener('fullscreenchange', retry);
  document.addEventListener('visibilitychange', retry);
  retry();
})();

import { functions, ensureAppCheck } from './firebase.js?v=20261213-session';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';

// The public booth list exposes only the site name, not the private bank settings.
async function loadSiteName() {
  try {
    await ensureAppCheck();
    const { data } = await httpsCallable(functions, 'listFestivalBooths')();
    const name = typeof data?.festivalName === 'string' ? data.festivalName.trim() : '';
    if (!name) return;
    const siteName = document.querySelector('#site-name');
    if (siteName) siteName.textContent = name;
    document.title = `${document.body.classList.contains('kiosk-page') ? '예약 신청' : '학생회 먹거리 부스'} · ${name}`;
  } catch (error) {
    console.warn('사이트 이름을 불러오지 못했습니다.', error);
  }
}

void loadSiteName();

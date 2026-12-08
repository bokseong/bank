import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { functions } from './firebase.js?v=20261117-1';
import { auth } from './firebase-staff.js?v=20261117-1';
import { qs, show, friendlyError } from './shared.js';

const getStaffSession = httpsCallable(functions, 'getStaffSession');

export function watchStaffAccess(page, openPage, clearPage) {
  const login = qs('#' + page + '-login');
  const view = qs('#' + page + '-view');
  const errorBox = qs('#' + page + '-login-error');
  const pending = qs('#access-pending');
  function display(panel) {
    for (const element of [login, view, pending]) {
      element.hidden = element !== panel;
      show(element, element === panel);
    }
  }

  let generation = 0;
  let opened = false;
  onAuthStateChanged(auth, async (user) => {
    const request = ++generation;
    display(pending);
    clearPage();
    if (opened) {
      // 이전 계정으로 그려 둔 예약 내역과 입력값을 함께 폐기한다.
      location.reload();
      return;
    }
    show(errorBox, false);
    if (!user || user.isAnonymous) {
      display(login);
      return;
    }
    try {
      const { data } = await getStaffSession();
      if (request !== generation || auth.currentUser?.uid !== user.uid) return;
      const profile = data?.profile;
      if (!profile?.active || !['admin', 'staff'].includes(profile.role)) {
        throw new Error('예약 운영 권한이 없습니다.');
      }
      if (page === 'settings' && profile.role !== 'admin') {
        throw new Error('1급 관리자만 설정 페이지에 접근할 수 있습니다.');
      }
      openPage(profile);
      opened = true;
      display(view);
    } catch (error) {
      if (request !== generation || auth.currentUser?.uid !== user.uid) return;
      clearPage();
      errorBox.textContent = friendlyError(error);
      show(errorBox, true);
      display(login);
    }
  });
}

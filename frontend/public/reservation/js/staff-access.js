import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { functions } from './firebase.js?v=20261213-session';
import { auth, db } from './firebase-staff.js?v=20261213-session';
import { doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { isAccountSuspended } from '../../account-suspension.js';
import { profileAccess, canOpenCouncil } from '../../profile-access.js?v=20261213-session';
import { qs, show, friendlyError } from './shared.js';

const getStaffSession = httpsCallable(functions, 'getStaffSession');

export function showStaffLoginError(error, page) {
  if (isAccountSuspended(error)) {
    location.replace('../suspended.html');
    return;
  }
  const box = qs('#' + page + '-login-error');
  box.textContent = friendlyError(error);
  show(box, true);
}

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
  let opened = false, stopProfile, openedRole;
  onAuthStateChanged(auth, user => {
  if (user?.emailVerified === false) return location.replace('../index.html');
    const request = ++generation;
    stopProfile?.();
    display(pending);
    clearPage();
    if (opened) {
      location.reload();
      return;
    }
    show(errorBox, false);
    if (!user || user.isAnonymous) {
      display(login);
      return;
    }
    const current = () => generation === request && auth.currentUser?.uid === user.uid;
    let checking = false, attempt = 0;
    function deny(error) {
      if (!current()) return;
      attempt++;
      checking = false;
      display(login);
      clearPage();
      errorBox.textContent = friendlyError(error);
      show(errorBox,true);
      if (opened) {
        stopProfile?.();
        location.replace('./index.html');
      }
    }
    stopProfile = profileAccess(db,user.uid,{doc,onSnapshot}).watch(async snapshot => {
      if (!current() || snapshot.metadata?.fromCache) return;
      const account = snapshot.data();
      if (account?.status === 'suspended') return location.replace('../suspended.html');
      if (!canOpenCouncil(account,page)) return deny(new Error(page === 'settings' ? '설정은 관리자만 사용할 수 있습니다.' : '예약 운영실은 관리자·축준위·학생회만 사용할 수 있습니다.'));
      const role = ['admin1','admin'].includes(account.role) ? 'admin' : 'staff';
      if (opened && role !== openedRole) return location.reload();
      if (opened || checking) return;
      const active = ++attempt;
      checking = true;
      display(pending);
      try {
        const {data} = await getStaffSession();
        if (!current() || active !== attempt) return;
        if (!data?.profile?.active || data.profile.role !== role || data.profile.uid !== user.uid) {
          throw new Error('예약 운영 권한이 없습니다.');
        }
        openedRole = role;
        openPage({...data.profile, bankRole:account.role});
        opened = true;
        display(view);
      } catch (error) {
        if (active === attempt) deny(error);
      }
    },deny);
  });
}

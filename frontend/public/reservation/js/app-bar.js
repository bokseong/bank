import { renderShortcuts } from '../../shortcut-nav.js';
import { shortcutProfile } from '../../account-shortcuts.js';
import { profileAccess, canOpenCouncil } from '../../profile-access.js?v=20261213-session';
// 은행 화면과 같은 상단 바: 로그인한 사람의 이름과 로그아웃 버튼을 보여 준다.
// 예약 홈·예약 신청은 여기서 로그아웃을 처리하고(은행 첫 화면으로 이동),
// 운영실·설정은 각 화면 스크립트가 자기 로그아웃 버튼(#admin-logout, #settings-logout)을 처리한다.
import { app } from './firebase.js?v=20261213-session';
import { auth, signOutReservation } from './firebase-staff.js?v=20261213-session';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { getFirestore, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

const box = document.querySelector('.app-bar-user');
const nameEl = document.querySelector('#app-user-name');
const nav = document.querySelector('.reservation-shortcuts, .guide-shortcuts');
let stopProfile, stopSite, authRevision = 0;
function staffEntry(profile) {
  const entry = document.querySelector('#staff-entry');
  if (!entry) return;
  const allowed = canOpenCouncil(profile);
  entry.classList.toggle('hidden', !allowed);
  document.querySelector('#staff-login-link')?.classList.toggle('hidden', allowed || Boolean(profile));
  if (allowed) document.querySelector('#staff-entry-label').textContent = ['admin','admin1'].includes(profile.role) ? '관리자로 로그인됨' : ['council','admin3'].includes(profile.role) ? '학생회로 로그인됨' : '축준위로 로그인됨';
}

onAuthStateChanged(auth, (user) => {
  if (user?.emailVerified === false) return location.replace('../index.html');
  const version = ++authRevision;
  stopSite?.();
  stopSite = null;
  let profile, authTime, config;
  const render = () => {
    if (version !== authRevision) return;
    const current = nav?.dataset.current ??
      (nav?.classList.contains('reservation-shortcuts') && !new URLSearchParams(location.search).has('booth') ? 'reservation/' : null);
    renderShortcuts(nav, config && authTime != null ? shortcutProfile(profile,authTime) : null, config, current);
  };
  render();
  stopProfile?.();
  stopProfile = null;
  staffEntry(null);
  if (!box && !nav) return;
  if (box) box.hidden = !user;
  if (!user) return;
  if (nameEl) nameEl.textContent = '사용자님';
  if (nav) {
    user.getIdTokenResult().then(token => {authTime = token.claims.auth_time; render();}).catch(()=>{});
    stopSite = onSnapshot(doc(getFirestore(app),'info','site'), {includeMetadataChanges:true}, snapshot => {
      if (snapshot.metadata?.fromCache) return;
      config = {systemOpen:true, ...snapshot.data()};
      render();
    }, () => {config=null; render();});
  }
  stopProfile = profileAccess(getFirestore(app), user.uid, {doc,onSnapshot}).watch( (snapshot) => {
    if (snapshot.metadata?.fromCache || auth.currentUser?.uid !== user.uid) return;
    profile = snapshot.data();
    if (profile?.status === 'suspended') return location.replace('../suspended.html');
    render();
    if (nameEl) nameEl.textContent = (profile?.name?.trim() || '사용자') + '님';
    staffEntry(profile);
  }, () => {
    if (auth.currentUser?.uid !== user.uid) return;
    if (nameEl) nameEl.textContent = '사용자님';
    profile = null;
    render();
    staffEntry(null);
  });
});

document.querySelector('#app-logout')?.addEventListener('click', async () => {
  await signOutReservation();
  location.href = '../index.html';
});

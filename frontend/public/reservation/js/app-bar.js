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
let stopProfile = null;
function staffEntry(profile) {
  const entry = document.querySelector('#staff-entry');
  if (!entry) return;
  const allowed = canOpenCouncil(profile);
  entry.classList.toggle('hidden', !allowed);
  document.querySelector('#staff-login-link')?.classList.toggle('hidden', allowed || Boolean(profile));
  if (allowed) document.querySelector('#staff-entry-label').textContent = '1급 관리자로 로그인됨';
}

onAuthStateChanged(auth, (user) => {
  stopProfile?.();
  stopProfile = null;
  staffEntry(null);
  if (!box) return;
  box.hidden = !user;
  if (!user) return;
  nameEl.textContent = '사용자님';
  stopProfile = profileAccess(getFirestore(app), user.uid, {doc,onSnapshot}).watch( (snapshot) => {
    if (snapshot.metadata?.fromCache || auth.currentUser?.uid !== user.uid) return;
    const profile = snapshot.data();
    nameEl.textContent = (profile?.name?.trim() || '사용자') + '님';
    staffEntry(profile);
  }, () => {
    if (auth.currentUser?.uid !== user.uid) return;
    nameEl.textContent = '사용자님';
    staffEntry(null);
  });
});

document.querySelector('#app-logout')?.addEventListener('click', async () => {
  await signOutReservation();
  location.href = '../index.html';
});

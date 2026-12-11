import { profileAccess } from '../../profile-access.js';
// 은행 화면과 같은 상단 바: 로그인한 사람의 이름과 로그아웃 버튼을 보여 준다.
// 예약 홈·예약 신청은 여기서 로그아웃을 처리하고(은행 첫 화면으로 이동),
// 운영실·설정은 각 화면 스크립트가 자기 로그아웃 버튼(#admin-logout, #settings-logout)을 처리한다.
import { app } from './firebase.js?v=20261117-1';
import { auth } from './firebase-staff.js?v=20261117-1';
import { onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { getFirestore, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

const box = document.querySelector('.app-bar-user');
const nameEl = document.querySelector('#app-user-name');
let stopProfile = null;

onAuthStateChanged(auth, (user) => {
  stopProfile?.();
  stopProfile = null;
  if (!box) return;
  box.hidden = !user;
  if (!user) return;
  nameEl.textContent = '사용자님';
  // 은행 회원 정보(users/{uid})에서 이름만 한 번 읽는다.
  stopProfile = profileAccess(getFirestore(app), user.uid, {doc,onSnapshot}).watch( (snapshot) => {
    if (snapshot.metadata?.fromCache) return;
    const name = snapshot.data()?.name;
    if (typeof name === 'string' && name.trim()) nameEl.textContent = `${name.trim()}님`;
    stopProfile?.();
    stopProfile = null;
  }, () => {});
});

document.querySelector('#app-logout')?.addEventListener('click', async () => {
  await signOut(auth);
  location.href = '../index.html';
});

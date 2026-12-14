import { watchStaffAccess } from './staff-access.js?v=20261213-session';
import { functions } from './firebase.js?v=20261213-session';
import { auth, db, signOutReservation } from './firebase-staff.js?v=20261213-session';
import { staffPasswordLogin } from '../../password-defense.js';
import { signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { qs, qsa, show, friendlyError, showToast, operationId, toDateTimeLocal, seoulDateTimeToIso, setBusy } from './shared.js';

const updateSettings = httpsCallable(functions, 'updateSettings');
const exportCsv = httpsCallable(functions, 'exportCsv');
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let settings = {};
let unsubscribers = [];

function loadSettingsPage(profile) {
  qs('#settings-role-label').textContent = profile.absoluteAdmin ? '절대 관리자 · 1급' : '1급 관리자';
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [
    onSnapshot(doc(db, 'reservation/council/settings/event'), (snapshot) => { settings = snapshot.data() || {}; renderSettings(); })
  ];
}

function renderSettings() {
  const form = qs('#event-settings-form');
  for (const name of ['eventName', 'serviceName', 'noShowGraceSeconds', 'noShowListSeconds']) form.elements[name].value = settings[name] ?? '';
  form.elements.reservationStartAt.value = toDateTimeLocal(settings.reservationStartAt);
  form.elements.reservationEndAt.value = toDateTimeLocal(settings.reservationEndAt);
}

qsa('[data-settings-tab]').forEach((button) => button.addEventListener('click', () => {
  qsa('[data-settings-tab]').forEach((item) => item.classList.toggle('active', item === button));
  qsa('[data-settings-panel]').forEach((panel) => show(panel, panel.dataset.settingsPanel === button.dataset.settingsTab));
}));

qs('#event-settings-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = event.submitter; const form = new FormData(event.currentTarget); setBusy(button, true);
  try {
    await updateSettings({ eventName: form.get('eventName'), serviceName: form.get('serviceName'), reservationStartAt: seoulDateTimeToIso(form.get('reservationStartAt')), reservationEndAt: seoulDateTimeToIso(form.get('reservationEndAt')), noShowGraceSeconds: Number(form.get('noShowGraceSeconds')), noShowListSeconds: Number(form.get('noShowListSeconds')), operationId: operationId() });
    showToast('설정을 저장했습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
});



qsa('[data-settings-export]').forEach((button) => button.addEventListener('click', async () => {
  setBusy(button, true, '생성 중…');
  try { const response = await exportCsv({ type: button.dataset.settingsExport }); const blob = new Blob(['\uFEFF', response.data.content], { type: 'text/csv;charset=utf-8' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = response.data.filename; link.click(); URL.revokeObjectURL(url); showToast(`${response.data.filename}을 내려받았습니다.`); }
  catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
}));

qs('#settings-login-form').addEventListener('submit', async (event) => { event.preventDefault(); show(qs('#settings-login-error'), false); try { await staffPasswordLogin(auth, functions, httpsCallable, signInWithEmailAndPassword, qs('#settings-email'), qs('#settings-password')); } catch (error) { qs('#settings-login-error').textContent = friendlyError(error); show(qs('#settings-login-error'), true); } });
qs('#settings-google-login').addEventListener('click', async () => { show(qs('#settings-login-error'), false); setBusy(qs('#settings-google-login'), true, 'Google 로그인 중…'); try { await signInWithPopup(auth, googleProvider); } catch (error) { qs('#settings-login-error').textContent = friendlyError(error); show(qs('#settings-login-error'), true); } finally { setBusy(qs('#settings-google-login'), false); } });
qs('#settings-logout').addEventListener('click', signOutReservation);
watchStaffAccess('settings', loadSettingsPage, () => {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
});

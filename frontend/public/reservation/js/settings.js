import { watchStaffAccess } from './staff-access.js';
import { functions } from './firebase.js?v=20261117-1';
import { auth, db } from './firebase-staff.js?v=20261117-1';
import { signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider, signOut } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { qs, qsa, show, friendlyError, showToast, operationId, formatDateTime, toDateTimeLocal, seoulDateTimeToIso, setBusy } from './shared.js';

const updateSettings = httpsCallable(functions, 'updateSettings');
const manageBreak = httpsCallable(functions, 'manageBreak');
const exportCsv = httpsCallable(functions, 'exportCsv');
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let settings = {};
let unsubscribers = [];

function loadSettingsPage(profile) {
  qs('#settings-role-label').textContent = profile.absoluteAdmin ? '절대 관리자 · 1급' : '1급 관리자';
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [
    onSnapshot(doc(db, 'settings', 'event'), (snapshot) => { settings = snapshot.data() || {}; renderSettings(); })
  ];
}

function renderSettings() {
  const form = qs('#event-settings-form');
  for (const name of ['eventName', 'serviceName', 'notice', 'noShowGraceSeconds', 'noShowListSeconds', 'maxHoldCount']) form.elements[name].value = settings[name] ?? '';
  form.elements.reservationStartAt.value = toDateTimeLocal(settings.reservationStartAt);
  form.elements.reservationEndAt.value = toDateTimeLocal(settings.reservationEndAt);
  form.elements.acceptingReservations.checked = settings.acceptingReservations === true;
  show(qs('#settings-break-active'), Boolean(settings.breakActive));
  show(qs('#settings-break-form'), !settings.breakActive);
  if (settings.breakActive) qs('#settings-break-text').textContent = `${settings.breakReason} · 예정 종료 ${formatDateTime(settings.breakPlannedEndAt)}`;
}

qsa('[data-settings-tab]').forEach((button) => button.addEventListener('click', () => {
  qsa('[data-settings-tab]').forEach((item) => item.classList.toggle('active', item === button));
  qsa('[data-settings-panel]').forEach((panel) => show(panel, panel.dataset.settingsPanel === button.dataset.settingsTab));
}));

qs('#event-settings-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = event.submitter; const form = new FormData(event.currentTarget); setBusy(button, true);
  try {
    await updateSettings({ eventName: form.get('eventName'), serviceName: form.get('serviceName'), notice: form.get('notice'), reservationStartAt: seoulDateTimeToIso(form.get('reservationStartAt')), reservationEndAt: seoulDateTimeToIso(form.get('reservationEndAt')), noShowGraceSeconds: Number(form.get('noShowGraceSeconds')), noShowListSeconds: Number(form.get('noShowListSeconds')), maxHoldCount: Number(form.get('maxHoldCount')), acceptingReservations: event.currentTarget.elements.acceptingReservations.checked, operationId: operationId() });
    showToast('설정을 저장했습니다.');
  } catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
});

qs('#settings-break-minutes').addEventListener('input', (event) => { qs('#settings-break-output').textContent = `${event.target.value}분`; });
qsa('.quick-reasons button').forEach((button) => button.addEventListener('click', () => { qs('#settings-break-reason').value = button.textContent; }));
qs('#settings-break-form').addEventListener('submit', async (event) => { event.preventDefault(); try { await manageBreak({ action: 'start', reason: qs('#settings-break-reason').value.trim(), minutes: Number(qs('#settings-break-minutes').value), operationId: operationId() }); showToast('휴식시간을 시작했습니다.'); } catch (error) { showToast(friendlyError(error), 5000); } });
qs('#settings-extend-break').addEventListener('click', async () => { try { await manageBreak({ action: 'extend', minutes: 5, operationId: operationId() }); showToast('5분 연장했습니다.'); } catch (error) { showToast(friendlyError(error), 5000); } });
qs('#settings-end-break').addEventListener('click', async () => { try { await manageBreak({ action: 'end', operationId: operationId() }); showToast('휴식시간을 끝냈습니다.'); } catch (error) { showToast(friendlyError(error), 5000); } });


qsa('[data-settings-export]').forEach((button) => button.addEventListener('click', async () => {
  setBusy(button, true, '생성 중…');
  try { const response = await exportCsv({ type: button.dataset.settingsExport }); const blob = new Blob(['\uFEFF', response.data.content], { type: 'text/csv;charset=utf-8' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = response.data.filename; link.click(); URL.revokeObjectURL(url); showToast(`${response.data.filename}을 내려받았습니다.`); }
  catch (error) { showToast(friendlyError(error), 5000); } finally { setBusy(button, false); }
}));

qs('#settings-login-form').addEventListener('submit', async (event) => { event.preventDefault(); show(qs('#settings-login-error'), false); try { await signInWithEmailAndPassword(auth, qs('#settings-email').value.trim(), qs('#settings-password').value); } catch (error) { qs('#settings-login-error').textContent = friendlyError(error); show(qs('#settings-login-error'), true); } });
qs('#settings-google-login').addEventListener('click', async () => { show(qs('#settings-login-error'), false); setBusy(qs('#settings-google-login'), true, 'Google 로그인 중…'); try { await signInWithPopup(auth, googleProvider); } catch (error) { qs('#settings-login-error').textContent = friendlyError(error); show(qs('#settings-login-error'), true); } finally { setBusy(qs('#settings-google-login'), false); } });
qs('#settings-logout').addEventListener('click', () => signOut(auth));
watchStaffAccess('settings', loadSettingsPage, () => {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
});

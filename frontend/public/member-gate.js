import { auth, db } from './reservation/js/firebase-staff.js?v=20261213-session';
import { profileAccess } from './profile-access.js?v=20261213-session';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

import { functions } from './reservation/js/firebase.js?v=20261213-session';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';

let recorded=false;
const root = document.documentElement;
let stop, owner;
function hide() {
  root.hidden = root.inert = true;
}
function deny() {
  hide();
  location.replace(new URL('./index.html', import.meta.url));
}
onAuthStateChanged(auth, user => {
  hide();
  stop?.();
  if (!user?.emailVerified || (owner && owner !== user.uid)) return deny();
  owner = user.uid;
  stop = profileAccess(db, owner, {doc, onSnapshot}).watch(snapshot => {
    const member = snapshot.data();
    if (!member || (member.uid ?? snapshot.id) !== owner || auth.currentUser?.uid !== owner ||
        member.status !== 'active' || member.withdrawalId || member.systemMerchant ||
        ['shop','settlement'].includes(member.role) || snapshot.metadata?.hasPendingWrites) return deny();
    if (!recorded) {
      recorded=true;
      void httpsCallable(functions,'initialMemberView')({webAccess:true,accessOnly:true}).catch(()=>{});
    }
    root.hidden = root.inert = false;
    for (const script of document.querySelectorAll('script[data-member-src]')) {
      const url = new URL(script.dataset.memberSrc, document.baseURI);
      script.removeAttribute('data-member-src');
      import(url.href).catch(deny);
    }
  }, deny);
}, deny);
window.addEventListener('pagehide', hide);
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

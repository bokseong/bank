import { profileAccess, rememberRoute } from '../../public/profile-access.js';
import { isAccountSuspended } from '../../public/account-suspension.js';
import { watchMember } from './memberStream';
import { httpsCallable } from 'firebase/functions';
import { storeWaitNotificationOwner } from './waitNotificationOwner';
import { onAuthStateChanged } from "firebase/auth";
import { useEffect, useRef, useState } from "react";
import { friendlyError } from "../domain";
import { app, auth, functions } from "../firebase";
import { base, defaultConfig, isRootAdmin, normalizeRole } from "./shared";

const initial = { loading: true, user: null, profile: null, config: defaultConfig, error: "" };
// Start the verified member request independently of the Firestore bundle.
const routeStore = { app };
const bootstrap = data => httpsCallable(functions, "initialMemberView", {timeout:5000})(data).then(r=>r.data);

export function useSession({ publicPage = false, withdrawalBusy = false, onVerified } = {}) {
  const [s, setS] = useState(initial);
  const stream = useRef(null);
  const signupPage = location.pathname.endsWith("/signup.html");

  useEffect(() => {
    let disposed = false, clear;
    const unsubscribe = onAuthStateChanged(auth, user => {
      if (disposed) return;
      clear?.();
      if ('caches' in window) storeWaitNotificationOwner(user?.emailVerified ? user.uid : null).catch(()=>{});
      if (!user || !user.emailVerified) {
        rememberRoute(routeStore);
        setS({ ...initial, loading: false, pendingEmail: user || null });
        return;
      }
      setS(initial);
      let closed = false, enrolled = false, version = 0, timer;
      const current = () => !closed && auth.currentUser?.uid === user.uid;
      clear = () => {
        closed = true;
        clearTimeout(timer);
        stream.current?.stop();
        stream.current = null;
      };
      function fail(error) {
        if (!current()) return;
        const endedSession = clear;
        clear();
        if (!publicPage && isAccountSuspended(error)) {
          location.replace(base + "suspended.html");
          return;
        }
        setS({ ...initial, user, loading: false, error: friendlyError(error) });
        // The site listener may lose access before the profile listener receives the suspension.
        if (!publicPage && error?.code === 'permission-denied') {
          import("../firestoreClient")
            .then(sdk => profileAccess(sdk.db, user.uid, sdk).get(sdk.getDocFromServer))
            .then(snapshot => {
              if (!disposed && clear === endedSession && auth.currentUser?.uid === user.uid &&
                  snapshot.data()?.status === 'suspended') location.replace(base + "suspended.html");
            }).catch(() => {});
        }
      }
      // A listener can wait indefinitely for the first non-cached response offline.
      timer = setTimeout(() => fail(new Error("연결이 지연되고 있습니다. 네트워크를 확인하고 다시 시도하세요.")), 30000);
      const token = user.getIdTokenResult();
      token.catch(fail);

      async function receive(snapshot, site, live = Boolean(snapshot.ref && site?.ref)) {
        if (!current()) return;
        if (!publicPage && snapshot.data()?.status === 'suspended') {
          clear();
          location.replace(base + "suspended.html");
          return;
        }
        const active = ++version;
        try {
          const { claims } = await token;
          if (!current() || active !== version) return;
          if (!snapshot.exists()) {
            if (enrolled) return fail(new Error("계정 정보가 삭제되었습니다."));
            if (!publicPage && await isRootAdmin(user)) {
              if (!current() || active !== version) return;
              await httpsCallable(functions, "provisionUserProfile")({bootstrapRoot:true});
              // The live profile listener follows the new route automatically.
              if (current() && signupPage) location.replace(base + "index.html");
              return;
            }
            if (!current() || active !== version) return;
            if (!publicPage && !signupPage) {
              location.replace(base + "signup.html");
              return;
            }
          } else {
            enrolled = true;
            if (signupPage) {
              location.replace(base + "index.html");
              return;
            }
          }
          clearTimeout(timer);
          const account = snapshot.data();
          setS({
            loading: false, user, error: "", authTime: claims.auth_time,
            live,
            refreshBalance: () => current() && stream.current?.refresh(),
            config: site?.exists() ? { ...defaultConfig, ...site.data() } : defaultConfig,
            profile: account ? { ...account, id: user.uid, role: normalizeRole(account.role) } : null,
          });
        } catch (error) {
          if (active === version) fail(error);
        }
      }
      const client = import("../firestoreClient");
      if (signupPage) {
        client.then(sdk => {
          if (current()) return profileAccess(sdk.db, user.uid, sdk).get(sdk.getDocFromServer).then(p => receive(p));
        }).catch(fail);
      } else {
        client.catch(fail); // Handle download errors even before the connection timer runs.
        stream.current = watchMember(routeStore, user.uid, {bootstrap, client}, receive, fail);
        onVerified?.();
      }
    });
    function reconnect(event) {
      if (event.type === "pageshow" && !event.persisted) return;
      if (document.visibilityState === "visible" && navigator.onLine) void stream.current?.revalidate();
    }
    window.addEventListener("online", reconnect);
    window.addEventListener("pageshow", reconnect);
    document.addEventListener("visibilitychange", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      window.removeEventListener("pageshow", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
      disposed = true;
      unsubscribe();
      clear?.();
    };
  }, [signupPage, publicPage, onVerified]);

  // The withdrawal consent dialog must survive temporary loss of site read access.
  useEffect(() => { stream.current?.pauseSite(withdrawalBusy); }, [withdrawalBusy, s.user]);

  if (s.profile?.boothSession && s.profile.boothSession.authTime !== s.authTime) {
    return { ...s, profile: { ...s.profile, boothSession: null } };
  }
  return s;
}

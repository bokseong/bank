import { profileAccess } from '../../public/profile-access.js';
import { httpsCallable } from 'firebase/functions';
import { storeWaitNotificationOwner } from './waitNotificationOwner';
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDocFromServer, onSnapshot } from "firebase/firestore";
import { useEffect, useState } from "react";
import { friendlyError } from "../domain";
import { auth, db, functions } from "../firebase";
import { base, defaultConfig, isRootAdmin, normalizeRole } from "./shared";

export function useSession({ publicPage = false, withdrawalBusy = false } = {}) {
  const [s, setS] = useState({
    loading: true,
    user: null,
    profile: null,
    config: defaultConfig,
    error: "",
  });
  const signupPage = location.pathname.endsWith("/signup.html");
  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        if ('caches' in window) {
          storeWaitNotificationOwner(user?.emailVerified ? user.uid : null).catch(()=>{});
        }
        try {
          if (user && !user.emailVerified) {
            return setS({loading:false, user:null, pendingEmail:user, profile:null, config:defaultConfig, error:""});
          }
          if (!user)
            return setS((x) => ({
              ...x,
              loading: false,
              pendingEmail: null,
              user: null,
              profile: null,
              error: "",
            }));
          setS(x => ({ ...x, pendingEmail:null, user: null, profile: null, loading: true, error: "" }));
          const access = profileAccess(db, user.uid, {doc, onSnapshot});
          const configRef = doc(db, "info", "site");
          // 로그인 직후 로컬 Firestore 캐시가 이전 이름·운영 설정을 먼저 돌려주는
          // 경우가 있다. 첫 화면은 서버에서 확인된 값으로만 구성해 표시 깜빡임을 막는다.
          // The site document is member-only. Resolve enrollment before reading it.
          let [p, token] = await Promise.all([access.get(getDocFromServer), user.getIdTokenResult()]);
          if (auth.currentUser?.uid !== user.uid) return;
          if (!publicPage && !p.exists() && await isRootAdmin(user)) {
            await httpsCallable(functions, 'provisionUserProfile')({bootstrapRoot:true});
            p = await access.get(getDocFromServer);
            if (auth.currentUser?.uid !== user.uid) return;
          }
          if (!publicPage && !p.exists() && !signupPage) {
            window.location.replace(`${base}signup.html`);
            return;
          }
          if (p.exists() && signupPage) {
            window.location.replace(`${base}index.html`);
            return;
          }
          const account=p.data();
          const configSnapshot=account?.status==="active" && !account.systemMerchant && !account.withdrawalId
            ? await getDocFromServer(configRef) : null;
          if (auth.currentUser?.uid !== user.uid) return;
          setS((x) => ({
            ...x,
            loading: false,
            user,
            error: "",
            authTime: token.claims.auth_time,
            config: configSnapshot?.exists()
              ? { ...defaultConfig, ...configSnapshot.data() }
              : defaultConfig,
            profile: p.exists()
              ? {
                  id: user.uid,
                  ...p.data(),
                  role: normalizeRole(p.data().role),
                }
              : null,
          }));
        } catch (error) {
          if (auth.currentUser?.uid !== user?.uid) return;
          console.error("세션 초기화 실패", error);
          setS((x) => ({
            ...x,
            loading: false,
            user,
            profile: null,
            error: friendlyError(error),
          }));
        }
      }),
    [signupPage, publicPage],
  );
  useEffect(() => {
    if (!s.user || signupPage) return;
    const a = profileAccess(db, s.user.uid, {doc,onSnapshot}).watch(
      (p) => {
        if (p.metadata.fromCache || auth.currentUser?.uid !== s.user.uid) return;
        if (!p.exists()) {
          setS(x => ({ ...x, profile: null, error: "계정 정보가 삭제되었습니다." }));
          return;
        }
        setS((x) => ({
          ...x,
          error: "",
          profile: {
            id: s.user.uid,
            ...p.data(),
            role: normalizeRole(p.data().role),
          },
        }));
      },
      () => {
        if (auth.currentUser?.uid === s.user.uid) setS(x => ({ ...x, profile: null, error: "계정 권한을 확인할 수 없습니다." }));
      },
    );
    return a;
  }, [s.user, signupPage]);
  // During withdrawal the server temporarily locks member-only reads. Detach
  // before that write so a permission error cannot unmount the consent dialog.
  const canReadSite=!withdrawalBusy && s.profile?.status==="active" && !s.profile.systemMerchant && !s.profile.withdrawalId;
  useEffect(() => {
    if(!canReadSite || !s.user || signupPage) return;
    let active = true;
    const stop = onSnapshot(doc(db, "info", "site"), {includeMetadataChanges:true}, (c) => {
      // 초기 캐시 스냅샷이 서버에서 읽은 설정을 이전 값으로 덮어쓰지 않게 한다.
      if (!active || c.metadata.fromCache || auth.currentUser?.uid !== s.user.uid) return;
      setS((x) => ({
        ...x,
        config: c.exists() ? { ...defaultConfig, ...c.data() } : defaultConfig,
      }));
    }, () => {
      if(active && auth.currentUser?.uid===s.user.uid) setS(x=>({...x,config:{...defaultConfig,systemOpen:false}}));
    });
    return () => { active=false; stop(); };
  }, [s.user, signupPage,canReadSite]);
  if (s.profile?.boothSession && s.profile.boothSession.authTime !== s.authTime) {
    return { ...s, profile: { ...s.profile, boothSession: null } };
  }
  return s;
}

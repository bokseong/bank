import { storeWaitNotificationOwner } from './waitNotificationOwner';
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDocFromServer, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { useEffect, useState } from "react";
import { friendlyError } from "../domain";
import { auth, db } from "../firebase";
import { base, defaultConfig, isRootAdmin, normalizeRole } from "./shared";

export function useSession() {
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
          storeWaitNotificationOwner(user?.uid).catch(()=>{});
        }
        try {
          if (!user)
            return setS((x) => ({
              ...x,
              loading: false,
              user: null,
              profile: null,
              error: "",
            }));
          setS(x => ({ ...x, user: null, profile: null, loading: true, error: "" }));
          const ref = doc(db, "users", user.uid);
          const configRef = doc(db, "info", "site");
          // 로그인 직후 로컬 Firestore 캐시가 이전 이름·운영 설정을 먼저 돌려주는
          // 경우가 있다. 첫 화면은 서버에서 확인된 값으로만 구성해 표시 깜빡임을 막는다.
          let [p, configSnapshot, token] = await Promise.all([getDocFromServer(ref), getDocFromServer(configRef), user.getIdTokenResult()]);
          if (auth.currentUser?.uid !== user.uid) return;
          if (!p.exists() && isRootAdmin(user)) {
            await setDoc(ref, {
              name: user.displayName || "최상위 관리자",
              studentId: "ADMIN",
              role: "admin1",
              status: "active",
              balance: 0,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            p = await getDocFromServer(ref);
          }
          if (!p.exists() && !signupPage) {
            window.location.replace(`${base}signup.html`);
            return;
          }
          if (p.exists() && signupPage) {
            window.location.replace(`${base}index.html`);
            return;
          }
          if (auth.currentUser?.uid !== user.uid) return;
          setS((x) => ({
            ...x,
            loading: false,
            user,
            error: "",
            authTime: token.claims.auth_time,
            config: configSnapshot.exists()
              ? { ...defaultConfig, ...configSnapshot.data() }
              : defaultConfig,
            profile: p.exists()
              ? {
                  id: p.id,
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
    [signupPage],
  );
  useEffect(() => {
    if (!s.user || signupPage) return;
    const a = onSnapshot(
      doc(db, "users", s.user.uid),
      { includeMetadataChanges: true },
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
            id: p.id,
            ...p.data(),
            role: normalizeRole(p.data().role),
          },
        }));
      },
      () => {
        if (auth.currentUser?.uid === s.user.uid) setS(x => ({ ...x, profile: null, error: "계정 권한을 확인할 수 없습니다." }));
      },
    );
    const b = onSnapshot(doc(db, "info", "site"), (c) => {
      // 초기 캐시 스냅샷이 서버에서 읽은 설정을 이전 값으로 덮어쓰지 않게 한다.
      if (c.metadata.fromCache) return;
      setS((x) => ({
        ...x,
        config: c.exists() ? { ...defaultConfig, ...c.data() } : defaultConfig,
      }));
    });
    return () => {
      a();
      b();
    };
  }, [s.user, signupPage]);
  if (s.profile?.boothSession && s.profile.boothSession.authTime !== s.authTime) {
    return { ...s, profile: { ...s.profile, boothSession: null } };
  }
  return s;
}

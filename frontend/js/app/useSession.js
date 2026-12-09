import { storeWaitNotificationOwner } from './waitNotificationOwner';
import { onAuthStateChanged, signOut } from "firebase/auth";
import { doc, getDocFromServer, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useRef, useState } from "react";
import { friendlyError } from "../domain";
import { auth, db, functions } from "../firebase";
import { askSignupType, base, defaultConfig, isRootAdmin, normalizeRole, requestProfileDetails } from "./shared";

export function useSession() {
  const [s, setS] = useState({
    loading: true,
    user: null,
    profile: null,
    config: defaultConfig,
    error: "",
  });
  const provisioningRef = useRef(false);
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
          if (!p.exists() && !isRootAdmin(user)) {
            if (provisioningRef.current) return;
            provisioningRef.current = true;
            let details = null;
            try {
              const signupType = await askSignupType();
              if (auth.currentUser?.uid !== user.uid) return;
              if (!signupType) {
                await signOut(auth);
                return;
              }
              if (!window.confirm("이용약관과 개인정보 수집·이용 안내를 확인하고 동의하시겠습니까? 동의하지 않으면 계정을 만들 수 없습니다.\n\n자세한 내용: about.html")) {
                alert("이용약관과 개인정보 수집·이용에 동의하지 않아 로그아웃되었습니다.");
                await signOut(auth);
                return;
              }
              while (true) {
                details = requestProfileDetails(signupType === "teacher", details?.name || "");
                if (!details) {
                  alert("가입 정보 입력을 취소하여 로그아웃되었습니다.");
                  await signOut(auth);
                  return;
                }
                try {
                  await httpsCallable(functions, "provisionUserProfile")({ ...details, termsAccepted: true, privacyAccepted: true });
                  break;
                } catch (provisionError) {
                  if (String(provisionError?.code || "").endsWith("already-exists")) {
                    alert("이미 사용 중인 학번입니다. 학번을 다시 입력해 주세요.");
                    continue;
                  }
                  throw provisionError;
                }
              }
            } finally {
              provisioningRef.current = false;
            }
            p = await getDocFromServer(ref);
            // 신규 계정은 로그인 화면·딥링크에 남지 않도록 홈으로 한 번만 이동한다.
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
    [],
  );
  useEffect(() => {
    if (!s.user) return;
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
  }, [s.user]);
  if (s.profile?.boothSession && s.profile.boothSession.authTime !== s.authTime) {
    return { ...s, profile: { ...s.profile, boothSession: null } };
  }
  return s;
}

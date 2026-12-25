// 미리보기 모드: 로그인 상태는 주소의 ?role=admin|staff|member|out 으로 고른다(기본 admin).
import { ROLE } from "./backend.js";
const OUT_KEY = "dev-mock-public-signed-out";
// 실제 SDK(browserSessionPersistence)처럼 로그인 상태를 sessionStorage에 남긴다(값은 backend.js가 처음에 맞춘다).
const AUTH_KEY = "firebase:authUser:mock:[DEFAULT]";
const userFor = (role) => ({ emailVerified: true, getIdTokenResult: async () => ({ claims: { auth_time: 1 } }), uid: `mock-${role}`, email: `${role}@example.com`, displayName: "미리보기 사용자", isAnonymous: false, providerData: [{ providerId: "google.com" }], getIdToken: async () => "mock-token" });
const signedIn = () => (ROLE !== "out" || location.pathname.includes("/festival/") || location.pathname.includes("/guide/") || /\/reservation\/(?:index\.html|reserve\.html)?$/.test(location.pathname)) && sessionStorage.getItem(OUT_KEY) !== "1";
const listeners = new Set();
let auth = null;
function setUser(user) {
  auth.currentUser = user;
  listeners.forEach((listener) => listener(user));
}
export const browserSessionPersistence = {};
export const browserPopupRedirectResolver = {};
export function initializeAuth() { auth ||= { authStateReady: async () => {}, currentUser: signedIn() ? userFor(ROLE) : null }; return auth; }
export const getAuth = initializeAuth;
export class GoogleAuthProvider { setCustomParameters() {} }
export function onAuthStateChanged(target, listener) {
  listeners.add(listener);
  setTimeout(() => listener(target.currentUser), 0);
  return () => listeners.delete(listener);
}
async function signIn() {
  if (ROLE === "out") throw Object.assign(new Error("미리보기에서 로그인하려면 화면 아래 선택칸에서 관리자·축준위·학생회나 상점을 고르세요."), { code: "auth/operation-not-allowed" });
  sessionStorage.removeItem(OUT_KEY); sessionStorage.setItem(AUTH_KEY, "1"); setUser(userFor(ROLE)); return { user: auth.currentUser };
}
export const signInWithEmailAndPassword = signIn;
export const signInWithPopup = signIn;
export async function signOut() { sessionStorage.setItem(OUT_KEY, "1"); sessionStorage.removeItem(AUTH_KEY); setUser(null); }

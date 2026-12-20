// 미리보기 전용 가짜 Firebase Auth. 항상 로그인된 상태로 시작한다.
import { ME } from "./data.js";

const user = { getIdTokenResult: async () => ({ claims: { auth_time: 1 } }), uid: ME, email: "preview@example.com", displayName: "미리보기", emailVerified: true, providerData: [{ providerId: "google.com" }], getIdToken: async () => "mock-token" };
export const onAuthStateChanged = (_auth, cb) => { setTimeout(() => cb(user), 0); return () => {}; };
const noop = async () => {};
export const signOut = async () => { alert("미리보기 모드에서는 로그아웃하지 않습니다."); };
export const signInWithEmailAndPassword = noop, createUserWithEmailAndPassword = noop, sendPasswordResetEmail = noop, sendEmailVerification = noop,
  signInWithPopup = noop, deleteUser = noop, reauthenticateWithCredential = noop, reauthenticateWithPopup = noop;
export const signInWithCustomToken = noop;
export const initializeRecaptchaConfig = noop;
// Preview mode cannot validate real email action codes.
export const checkActionCode = async () => { throw Object.assign(new Error(), {code:"auth/invalid-action-code"}); };
export const verifyPasswordResetCode = checkActionCode, applyActionCode = checkActionCode, confirmPasswordReset = checkActionCode;
export class GoogleAuthProvider {}
export class GithubAuthProvider {}
export const EmailAuthProvider = { credential: () => ({}) };

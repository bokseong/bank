// 미리보기 모드에서 frontend/js/firebase.js 대신 쓰인다. 실제 Firebase에 연결하지 않는다.
import "./role-switcher.js";
import { ME } from "./data.js";

export const app = {};
// 부스 담당자 모드 전환 화면이 로그인 방식(providerData)을 읽으므로 함께 둔다.
export const auth = { currentUser: { uid: ME, providerData: [{ providerId: "google.com" }], getIdToken: async () => "mock-token" } };
export const db = {};
export const functions = {};
export const getRtdb = async () => ({});

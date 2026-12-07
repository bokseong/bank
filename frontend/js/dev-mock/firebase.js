// 미리보기 모드에서 frontend/js/firebase.js 대신 쓰인다. 실제 Firebase에 연결하지 않는다.
import "./role-switcher.js";
import { ME } from "./data.js";

export const app = {};
export const auth = { currentUser: { uid: ME } };
export const db = {};
export const functions = {};
export const getRtdb = async () => ({});

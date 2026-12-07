// 미리보기 모드: Cloud Functions 호출을 backend.js의 가짜 서버로 보낸다.
import { call } from "./backend.js";
export const getFunctions = () => ({});
export const httpsCallable = (_functions, name) => (input) => call(name, input);

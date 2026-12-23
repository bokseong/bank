import {label} from '../../../functions/bank/bs-codes.js';
import { recordAppCheck } from "../../public/app-check-log.js";
const units = {d:86400, h:3600, m:60, s:1};

export function appCheckNotice(error, now = Date.now()) {
  if (!String(error?.code || "").startsWith("appCheck/")) return null;
  const duration = String(error.customData?.time || "");
  let seconds = 0;
  for (const [,value,unit] of duration.matchAll(/(\d+)([dhms])/g)) {
    seconds += Number(value) * units[unit];
  }
  const throttled = ["appCheck/throttled","appCheck/initial-throttle"].includes(error.code);
  return {
    throttled,
    message: (throttled ? "Firebase에서 앱 인증 재시도를 일시적으로 제한했습니다." : "앱 인증을 완료하지 못했습니다.")+' '+label(throttled?'SEC-61':'SEC-60'),
    until: throttled && seconds ? now + seconds * 1000 : null,
    status: Number(error.customData?.httpStatus) || null
  };
}

export function notifyAppCheck(error,show=true,notice=appCheckNotice(error)) {
  if (notice) recordAppCheck(error);
  if (notice && show && typeof window !== "undefined" && window.dispatchEvent) {
    window.dispatchEvent(new CustomEvent("festival:app-check", {detail:notice}));
  }
  return notice?.message;
}

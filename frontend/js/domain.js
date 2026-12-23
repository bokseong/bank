import { notifyAppCheck } from "./app/appCheckNotice.js";
export const won=n=>`${Number(n||0).toLocaleString('ko-KR')}원`;
export function validAmount(value,max=1_000_000){const n=Number(value);return Number.isInteger(n)&&n>0&&n<=max?n:null}
import {codes,label,ticketPattern,validCode} from '../../functions/bank/bs-codes.js';

const mapping = {
  'auth/invalid-credential':'SEC-01','auth/wrong-password':'SEC-01','auth/email-already-in-use':'SEC-01',
  'auth/popup-closed-by-user':'SEC-02','auth/popup-blocked':'SEC-03',
  'auth/account-exists-with-different-credential':'SEC-11','auth/weak-password':'SEC-20',
  'auth/internal-error':'SEC-99','auth/network-request-failed':'SYS-01',
  'functions/unauthenticated':'SEC-80','functions/permission-denied':'SEC-50','permission-denied':'SEC-50',
  'functions/resource-exhausted':'SYS-02','functions/unavailable':'SYS-01','functions/deadline-exceeded':'SYS-01',
  'unavailable':'SYS-21','firestore/unavailable':'SYS-21'
};
export function friendlyError(error, fallback) {
  const notice=notifyAppCheck(error);
  if(notice)return notice;
  const details=error?.details;
  const server=validCode(details?.bsCode);
  const code=server?details.bsCode:details?.reason==='passkey_session_invalid'?'SEC-32':
    validCode(fallback)?fallback:validCode(error?.bsCode)?error.bsCode:
    Object.hasOwn(mapping,error?.code)?mapping[error.code]:'SYS-99';
  // Preserve actionable application validation messages, never put them in reports.
  const business=['functions/failed-precondition','functions/invalid-argument','functions/not-found',
    'functions/already-exists','functions/out-of-range','functions/aborted'].includes(error?.code);
  if(code==='SYS-99' && (business || !error?.code) && /^[가-힣]/.test(error?.message))return error.message;
  const [level,title,hint]=codes[code];
  const ticket=server && typeof details.ticket==='string' && ticketPattern.test(details.ticket)?details.ticket:'';
  if(level>=3 && typeof window!=='undefined' && window.dispatchEvent){
    window.dispatchEvent(new CustomEvent('festival:incident',{detail:{code,ticket}}));
  }
  return [title,hint,label(code),ticket && '문의 '+ticket].filter(Boolean).join(' ');
}

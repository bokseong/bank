import { appCheckNotice, notifyAppCheck } from "./app/appCheckNotice.js";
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
export function loginCounter(){
  const counts=new Map();
  return code=>{
    const count=(counts.get(code)||0)+1;
    counts.set(code,count);
    return count>=5;
  };
}

export function friendlyError(error, fallback, loginAttempt) {
  const appNotice=appCheckNotice(error);
  const notice=notifyAppCheck(error,!loginAttempt,appNotice);
  if(notice&&!loginAttempt)return notice;
  const details=error?.details;
  const server=validCode(details?.bsCode);
  const code=notice?(appNotice.throttled?'SEC-61':'SEC-60'):
    server?details.bsCode:details?.reason==='passkey_session_invalid'?'SEC-32':
    validCode(fallback)?fallback:validCode(error?.bsCode)?error.bsCode:
    Object.hasOwn(mapping,error?.code)?mapping[error.code]:'SYS-99';
  // Preserve actionable application validation messages, never put them in reports.
  const business=['functions/failed-precondition','functions/invalid-argument','functions/not-found',
    'functions/already-exists','functions/out-of-range','functions/aborted'].includes(error?.code);
  if(!loginAttempt && code==='SYS-99' && (business || !error?.code) && /^[가-힣]/.test(error?.message))return error.message;
  const [level,title,hint]=codes[code];
  const ticket=server && typeof details.ticket==='string' && ticketPattern.test(details.ticket)?details.ticket:'';
  const show=loginAttempt?loginAttempt(code):level>=3;
  if(show && typeof window!=='undefined' && window.dispatchEvent){
    window.dispatchEvent(new CustomEvent('festival:incident',{detail:{code,ticket,login:!!loginAttempt}}));
  }
  if(notice)return notice;
  if(loginAttempt&&code==='SYS-99'&&!error?.code&&/^[가-힣]/.test(error?.message))return error.message+' '+label(code);
  return [title,hint,label(code),ticket && '문의 '+ticket].filter(Boolean).join(' ');
}

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { httpsCallable } from 'firebase/functions';
import { signInWithCustomToken } from 'firebase/auth';
import { auth, functions } from '../firebase';

async function invoke(name,action,data={}) {
  return (await httpsCallable(functions,name,{limitedUseAppCheckTokens:true})({action,...data})).data;
}

export const paymentAction=(action,data)=>invoke('paymentVerification',action,data);
const keyAction=(action,data)=>invoke('accountPasskey',action,data);

async function device(operation, optionsJSON) {
  try { return await operation({optionsJSON}); }
  catch { throw new Error('패스키 인증을 완료하지 못했습니다. 기기 잠금과 브라우저 지원 여부를 확인하세요.'); }
}

export async function loginWithKey() {
  const {requestId,options}=await keyAction('startLogin');
  const response=await device(startAuthentication,options);
  const {token}=await keyAction('login',{requestId,response});
  return signInWithCustomToken(auth,token);
}

export async function registerKey() {
  const {requestId,options}=await keyAction('startRegistration');
  const response=await device(startRegistration,options);
  await keyAction('register',{requestId,response});
}

export async function authorize(method,target,amount,code) {
  if (method==='none') return {};
  const data={target,amount};
  if (method==='passkey') {
    const {requestId,options}=await paymentAction('startPaymentKey',data);
    const response=await device(startAuthentication,options);
    return paymentAction('confirmPaymentKey',{...data,requestId,response});
  }
  if (method!=='pin') throw new Error('내 정보에서 결제 보안을 다시 설정하세요.');
  if (!/^[0-9]{6}$/.test(code)) throw new Error('숫자 6자리를 입력하세요.');
  return paymentAction('approvePayment',{...data,code});
}

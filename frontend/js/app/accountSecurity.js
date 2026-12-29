import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import {httpsCallable} from './deviceCall';
import { signInWithCustomToken } from 'firebase/auth';
import { auth, functions } from '../firebase';
import { passkeySupport, promptDevice } from './passkeyBrowser';

async function invoke(name,action,data={}) {
  return (await httpsCallable(functions,name,{limitedUseAppCheckTokens:true})({action,...data})).data;
}

export const paymentAction=(action,data)=>invoke('paymentVerification',action,data);
const keyAction=(action,data)=>invoke('accountPasskey',action,data);

function requireDevice(login=false) {
  if (!passkeySupport(window)) throw Object.assign(new Error('이 앱에서는 패스키를 열 수 없습니다. Chrome 또는 Safari에서 진행해 주세요.'),login?{bsCode:'SEC-33'}:{});
}

async function device(operation, optionsJSON, title) {
  try { return await promptDevice(operation,optionsJSON,title); }
  catch (error) {
    if (error.name === 'InvalidStateError') throw new Error('기기에 이미 등록된 패스키가 있는지 확인해 주세요.');
    if (['NotAllowedError','AbortError'].includes(error.name)) throw Object.assign(new Error('패스키 인증이 취소되었거나 브라우저에서 허용되지 않았습니다. 다시 시도하거나 외부 브라우저에서 열어 주세요.'),{name:error.name});
    throw new Error('패스키를 사용할 수 없습니다. 기기 잠금을 확인하고 Chrome 또는 Safari에서 다시 시도해 주세요.');
  }
}

export async function loginWithKey(setStage=()=>{}) {
  setStage("challenge");
  requireDevice(true);
  const {requestId,options}=await keyAction('startLogin');
  setStage("device");
  const response=await device(startAuthentication,options,'패스키로 로그인할까요?');
  setStage('verify');
  const {token}=await keyAction('login',{requestId,response});
  setStage('token');
  return signInWithCustomToken(auth,token);
}

export async function registerKey() {
  requireDevice();
  const {requestId,options}=await keyAction('startRegistration');
  const response=await device(startRegistration,options,'이 기기에 패스키를 등록할까요?');
  await keyAction('register',{requestId,response});
}

export async function authorize(method,target,amount,code) {
  if (method==='none') return {};
  const data={target,amount};
  if (method==='passkey') {
    requireDevice();
    const {requestId,options}=await paymentAction('startPaymentKey',data);
    const response=await device(startAuthentication,options,target==='change'?'결제 보안 설정을 변경할까요?':amount.toLocaleString('ko-KR')+'원 결제를 인증할까요?');
    return paymentAction('confirmPaymentKey',{...data,requestId,response});
  }
  if (method!=='pin') throw new Error('설정에서 결제 보안 방식을 다시 선택하세요.');
  if (!/^[0-9]{6}$/.test(code)) throw new Error('숫자 6자리를 입력하세요.');
  return paymentAction('approvePayment',{...data,code});
}

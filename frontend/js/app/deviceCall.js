import {httpsCallable as firebaseCall} from 'firebase/functions';

// A browser profile is the scope, not a hardware identifier or proof of identity.
let browserId;
function installation(){
  if(browserId)return browserId;
  const key='festival:browser-id';
  try{
    const stored=localStorage.getItem(key);
    if(/^[a-f0-9]{32}$/.test(stored))return browserId=stored;
  }catch{}
  browserId=crypto.randomUUID().replaceAll('-','');
  try{localStorage.setItem(key,browserId);}catch{}
  return browserId;
}

export function httpsCallable(functions,name,options){
  const call=firebaseCall(functions,name,options);
  if(['sendAccountEmail','checkPasswordExposure'].includes(name))return call;
  return data=>{
    if((name==='accountPasskey'&&['startLogin','login'].includes(data?.action))||
       typeof window==='undefined'||!globalThis.crypto?.randomUUID||
       (data!=null&&(typeof data!=='object'||Array.isArray(data))))return call(data);
    return call({...data,_bsBrowser:installation()});
  };
}

export function passkeySupport(win) {
  const api=win.navigator.credentials;
  return !!(win.isSecureContext && win.PublicKeyCredential &&
    typeof api?.get==='function' && typeof api?.create==='function');
}

export function passkeyBrowser(ua) {
  const naver=/NAVER(?:\(|\/|\s|$)|NAVERAPP|NAVER_SEARCH|inapp;\s*search/i.test(ua);
  const android=/Android/i.test(ua);
  return {naver,android};
}

// An in-app browser may lose transient activation while fetching a challenge.
// Call WebAuthn directly inside a fresh tap, without another network round trip.
export function promptDevice(operation,optionsJSON,title) {
  const start=()=>operation({optionsJSON});
  if(!passkeyBrowser(navigator.userAgent).naver || !window.HTMLDialogElement?.prototype.showModal) return start();
  return new Promise((resolve,reject)=>{
    const dialog=document.createElement('dialog');
    dialog.className='passkey-confirm';
    dialog.setAttribute('aria-label',title);
    const summary=document.createElement('p');
    summary.textContent=title;
    const confirm=document.createElement('button'), cancel=document.createElement('button');
    confirm.type=cancel.type='button';
    confirm.textContent='패스키로 계속';
    cancel.textContent='취소';
    cancel.className='secondary';
    dialog.append(summary,confirm,cancel);
    document.body.append(dialog);
    function cleanup(){
      clearTimeout(timer);
      window.removeEventListener('pagehide',dismiss);
      dialog.remove();
    }
    function dismiss(){
      cleanup();
      reject(new DOMException('Cancelled','NotAllowedError'));
    }
    const timer=setTimeout(dismiss,25000);
    window.addEventListener('pagehide',dismiss);
    dialog.oncancel=cancel.onclick=dismiss;
    confirm.onclick=()=>{
      cleanup();
      try { resolve(start()); } catch(error) { reject(error); }
    };
    try { dialog.showModal(); } catch(error) { cleanup();reject(error); }
  });
}

// Only take the current app page and a validated order reference into another
// browser. Never copy Firebase tokens, return URLs or an entire query string.
export function continuationUrl(href,order) {
  const url=new URL(href);
  const params=Object.fromEntries(url.searchParams);
  url.search='';url.hash='';
  if(url.pathname.endsWith('/payment.html')) {
    const {orderId,shopId,checkout}=order || params;
    const valid=s=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(s);
    if(valid(checkout)&&!orderId&&!shopId)url.searchParams.set('checkout',checkout);
    else if(!checkout&&valid(orderId)&&valid(shopId)){
      url.searchParams.set('orderId',orderId);
      url.searchParams.set('shopId',shopId);
    }
  }
  return url.href;
}
export function chromeIntent(link) {
  const u=new URL(link);
  if(u.origin!=='https://bokseong.github.io'||!/^\/bank\/(?:preview\/)?(?:index\.html|settings\.html|payment\.html)?$/.test(u.pathname))return null;
  return 'intent://'+u.host+u.pathname+new URL(continuationUrl(link)).search+'#Intent;scheme=https;package=com.android.chrome;end';
}

import { useState } from 'react';
import { passkeyBrowser, passkeySupport, continuationUrl, chromeIntent } from '../app/passkeyBrowser';

export function PasskeyHelp({order,failed=false,busy=false}) {
  const [copied,setCopied]=useState('');
  const {naver,android}=passkeyBrowser(navigator.userAgent);
  if(!naver && passkeySupport(window) && !failed)return null;
  const url=continuationUrl(location.href,order);
  const chrome=android && chromeIntent(url);
  const browser=android?'Chrome':/iPhone|iPad|Macintosh/i.test(navigator.userAgent)?'Safari':'기본 브라우저';
  async function copy(){
    try{await navigator.clipboard.writeText(url);setCopied(url);}
    catch{setCopied('manual');}
  }
  return <aside className="passkey-help" aria-label="패스키 사용 안내">
    <strong>{naver?'네이버 앱에서 패스키가 열리지 않나요?':'패스키 사용 안내'}</strong>
    <p>{browser}에서 이 페이지를 열어 같은 계정으로 로그인한 뒤 다시 시도하세요.
      {order?' 결제 기한은 연장되지 않습니다. 결제 주소는 다른 사람과 공유하지 마세요.':''}</p>
    {chrome && <button type="button" className="secondary" disabled={busy} onClick={()=>location.assign(chrome)}>Chrome에서 열기</button>}
    <button type="button" className="secondary" disabled={busy} onClick={copy}>이 페이지 주소 복사</button>
    {copied===url && <p role="status">주소를 복사했습니다. {browser} 주소창에 붙여넣으세요.</p>}
    {copied==='manual' && <label>주소를 길게 눌러 복사하세요<input readOnly value={url} onFocus={e=>e.target.select()} /></label>}
  </aside>;
}

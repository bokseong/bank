import {it,expect} from 'vitest';
import {passkeyBrowser,passkeySupport,chromeIntent,continuationUrl} from './passkeyBrowser';
const base='https://bokseong.github.io/bank/';
it('recognizes Naver on Android and iOS without disabling capable webviews',()=>{
  expect(passkeyBrowser('Android 16; wv NAVER(inapp; search; 2300)')).toEqual({naver:true,android:true});
  expect(passkeyBrowser('iPhone NAVER/12.3').naver).toBe(true);
  expect(passkeyBrowser('Android Chrome').naver).toBe(false);
  const w={isSecureContext:true,navigator:{credentials:{get(){},create(){}}},PublicKeyCredential:{}};
  expect(passkeySupport(w)).toBe(true);
  expect(passkeySupport({...w,isSecureContext:false})).toBe(false);
  expect(passkeySupport({...w,navigator:{}})).toBe(false);
});
it('preserves only order references, including a scanned QR, without exposing tokens',()=>{
  const page=base+'payment.html';
  expect(continuationUrl(page+'?checkout=abc&token=secret#xyz')).toBe(page+'?checkout=abc');
  const scan=continuationUrl(page,{orderId:'test-1',shopId:'booth-2112'});
  expect(scan).toBe(page+'?orderId=test-1&shopId=booth-2112');
  expect(chromeIntent(scan)).toContain('package=com.android.chrome');
  expect(chromeIntent(scan+'&token=x#other')).toEqual(chromeIntent(scan));
  expect(chromeIntent(base+'settings.html?token=x')).not.toContain('token=');
  expect(continuationUrl(page+'?checkout=abc&orderId=a&shopId=b')).toBe(page);
  expect(chromeIntent('https://other.example/bank/')).toBeNull();
  expect(continuationUrl(page+'?checkout=bad%3Bintent')).toBe(page);
  expect(continuationUrl(base+'settings.html?next=bad')).toBe(base+'settings.html');
});

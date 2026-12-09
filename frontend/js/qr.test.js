import {describe,it,expect,vi} from 'vitest';import {makeOrderQr,makePaymentUrl,parseOrderQr} from './qr.js';
describe('주문 QR',()=>{it('BK1 주문 식별자만 해석',()=>{const q=parseOrderQr(makeOrderQr({orderId:'order_123456',shopId:'shop_123456'}));expect(q.orderId).toBe('order_123456');expect(q.shopId).toBe('shop_123456')});it('잘못된 주문 QR 거부',()=>expect(()=>parseOrderQr('{"v":2}')).toThrow())});

it('새 결제 링크는 기본 카메라와 은행 스캐너에서 같은 주문을 가리킨다',()=>{
  vi.stubGlobal('location',{origin:'https://example.com'});
  try {
    const order={orderId:'order_123456',shopId:'shop_123456'};
    const url=makePaymentUrl(order);
    expect(new URL(url).pathname).toMatch(/payment\.html$/);
    expect(parseOrderQr(url)).toEqual(order);
    expect(()=>parseOrderQr(url.replace('example.com','other.example'))).toThrow();
  } finally { vi.unstubAllGlobals(); }
});

import {describe,it,expect,vi} from 'vitest';import {settleQrOrder,makeOrderQr,makePaymentUrl,parseOrderQr} from './qr.js';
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

it('결제 응답이 끊겨도 서버에서 본인 결제가 확인되면 재청구하지 않는다', async()=>{
  const charge=vi.fn().mockRejectedValue({code:'functions/deadline-exceeded'});
  const read=vi.fn().mockResolvedValue({status:'paid',payerUid:'student'});
  await settleQrOrder({charge,read,payerUid:'student'});
  expect(charge).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});
it('서버에서 미결제로 확인한 주문만 최대 세 번 시도한다',async()=>{
  vi.useFakeTimers();
  try {
    const error={code:'functions/aborted'};
    const charge=vi.fn().mockRejectedValue(error);
    const read=vi.fn().mockResolvedValue({status:'pending',expiresAt:{toMillis:()=>Date.now()+60000}});
    const result=expect(settleQrOrder({charge,read,payerUid:'student'})).rejects.toBe(error);
    await vi.runAllTimersAsync();
    await result;
    expect(charge).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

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
import {donationUrl,parseDonationQr} from './app/donationQr';
it('기부 QR은 동일 사이트의 가격 없는 현장 기부 화면으로만 연결한다',()=>{
  vi.stubGlobal('location',{origin:'https://example.com'});
  try {
    const token='a'.repeat(32), boothId='gift-booth';
    const url=donationUrl(boothId,token);
    expect(parseDonationQr(url)).toEqual({boothId,token});
    expect(parseDonationQr(url+'&amount=3000')).toBeNull();
    expect(parseDonationQr(url.replace('example.com','other.example'))).toBeNull();
    expect(parseDonationQr(makePaymentUrl({orderId:'order_123456',shopId:'shop_123456'}))).toBeNull();
  } finally {vi.unstubAllGlobals();}
});
it('returns the same receipt number from a payment response and a recovered paid order',async()=>{
  const reservationNo='booth-3200-gym-01-0001';
  const charge=async()=>({data:{reservationNo}});
  expect(await settleQrOrder({charge})).toBe(reservationNo);
  const retry=async()=>{throw Object.assign(new Error(),{code:'functions/unavailable'});};
  const read=async()=>({status:'paid',payerUid:'student',reservationNo});
  expect(await settleQrOrder({charge:retry,read,payerUid:'student'})).toBe(reservationNo);
});

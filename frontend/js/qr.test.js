import {describe,it,expect} from 'vitest';import {makeOrderQr,parseOrderQr} from './qr.js';
describe('주문 QR',()=>{it('BK1 주문 식별자만 해석',()=>{const q=parseOrderQr(makeOrderQr({orderId:'order_123456',shopId:'shop_123456'}));expect(q.orderId).toBe('order_123456');expect(q.shopId).toBe('shop_123456')});it('잘못된 주문 QR 거부',()=>expect(()=>parseOrderQr('{"v":2}')).toThrow())});

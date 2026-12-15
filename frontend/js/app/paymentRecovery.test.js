import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {trackPayment,outstandingPayments,recoverPayments,paymentUnclear} from './paymentRecovery';
beforeEach(()=>{
  const data=new Map();
  vi.stubGlobal('localStorage',{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)});
  vi.stubGlobal('window',new EventTarget());
});
afterEach(()=>vi.unstubAllGlobals());
it('rechecks only the signed-in user, forgets confirmed results and never retries a debit',async()=>{
  trackPayment('a','qr','first');
  trackPayment('a','qr','first');
  trackPayment('a','council','second');
  trackPayment('b','qr','different');
  const read=vi.fn(async kind=>kind==='qr'?'paid':'pending');
  expect(await recoverPayments('a',read)).toEqual({paid:1,unknown:1,closed:0});
  expect(read).toHaveBeenCalledTimes(2);
  expect(outstandingPayments('b')[0].id).toBe('different');
  expect(outstandingPayments('a')[0].id).toBe('second');
  expect((await recoverPayments('a',async()=>{throw Error('offline');})).unknown).toBe(1);
  expect((await recoverPayments('a',async()=>'expired')).closed).toBe(1);
  expect(outstandingPayments('a')).toEqual([]);
});
it('forgets stale records and tolerates blocked storage',()=>{
  trackPayment('u','qr','order');
  expect(outstandingPayments('u',Date.now()+86400001)).toEqual([]);
  vi.stubGlobal('localStorage',null);
  expect(()=>trackPayment('u','qr','blocked')).not.toThrow();
  expect(paymentUnclear({code:'functions/unavailable'})).toBe(true);
  expect(paymentUnclear({code:'functions/permission-denied'})).toBe(false);
});

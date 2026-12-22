import {it,expect,vi} from 'vitest';
import {ensurePushSubscription} from './pushSubscription';

it('keeps current or uninspectable subscriptions and renews only a confirmed key mismatch',async()=>{
  const key = Uint8Array.of(1,2,3);
  const existing = {options:{}, unsubscribe:vi.fn().mockResolvedValue(true)};
  const manager = {getSubscription:async()=>existing,subscribe:vi.fn().mockResolvedValue('new')};
  expect(await ensurePushSubscription(manager,key)).toBe(existing);
  existing.options.applicationServerKey=key.slice().buffer;
  expect(await ensurePushSubscription(manager,key)).toBe(existing);
  expect(existing.unsubscribe).not.toHaveBeenCalled();
  existing.options.applicationServerKey=Uint8Array.of(1,2,4).buffer;
  expect(await ensurePushSubscription(manager,key)).toBe('new');
  expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
  expect(manager.subscribe).toHaveBeenCalledWith({userVisibleOnly:true,applicationServerKey:key});
});

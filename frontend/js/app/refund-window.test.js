import {expect,test} from 'vitest';
import {refundWindow} from './refund-window';

test('pickup deadline applies to requests, not approvals',()=>{
  const start=1800000000000;
  for (const item of [{reservationStatus:'picked_up',pickupAt:{toMillis:()=>start}},
      {pickupDeclined:true,refundUntil:start+600000}]) {
    expect(refundWindow(item,null,start+540000).remaining).toContain('1분 00초');
    expect(refundWindow(item,null,start+600000).blocked).toBeTruthy();
    expect(refundWindow(item,'awaiting_consent',start+660000)).toEqual({});
    expect(refundWindow(item,'approved',start+660000)).toEqual({});
  }
  expect(refundWindow({reservationStatus:'no_show'},null,start).blocked).toContain('미수령');
  expect(refundWindow({reservationStatus:'waiting'},null,start)).toEqual({});
});

test('free payments cannot be refunded before or after pickup',()=>{
  for (const reservationStatus of ['waiting','picked_up']) {
    expect(refundWindow({type:'payment',amount:0,reservationStatus},null,0).blocked).toContain('환불 불가');
  }
  expect(refundWindow({type:'payment',amount:100},null,0)).toEqual({});
});

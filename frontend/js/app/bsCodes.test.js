import {it,expect,vi} from 'vitest';
import {friendlyError,loginCounter} from '../domain';
import {codes,label} from '../../../functions/bank/bs-codes.js';
import {appCheckNotice} from './appCheckNotice';

it('uses the catalogue and redacts unknown server errors',()=>{
  for(const code of Object.keys(codes))expect(label(code)).toMatch(/^BS-(SEC|SYS|PAY|EVT)-\d\d \(L[0-4]\)$/);
  expect(friendlyError({code:'functions/internal',message:'private'})).not.toContain('private');
  expect(friendlyError({code:'functions/permission-denied',details:{reason:'passkey_session_invalid'}})).toContain('BS-SEC-32');
  expect(appCheckNotice({code:'appCheck/throttled'}).message).toContain('BS-SEC-61');
  expect(friendlyError({code:'functions/failed-precondition',message:'예약 마감'})).toBe('예약 마감');
});
it('only displays well-formed server tickets',()=>{
  const details={bsCode:'PAY-90',ticket:'K7M3-8X2P'};
  expect(friendlyError({details})).toContain('BS-PAY-90 (L3) 문의 K7M3-8X2P');
  expect(friendlyError({details:{...details,ticket:'secret'}})).not.toContain('secret');
  expect(friendlyError({code:'functions/unavailable'},'PAY-41')).toContain('BS-PAY-41');
});

it('login notices start on the fifth occurrence per code in the login screen',()=>{
  const count=loginCounter();
  for(let n=0;n<4;n++){
    expect(count('SEC-01')).toBe(false);
    expect(count('SEC-61')).toBe(false);
  }
  expect(count('SEC-01')).toBe(true);
  expect(count('SEC-01')).toBe(true);
  expect(count('SEC-61')).toBe(true);
  expect(loginCounter()('SEC-01')).toBe(false);
});

it('reports login failures inline before showing a contact dialog on attempt five',()=>{
  const count=loginCounter();
  const dispatchEvent=vi.fn();
  vi.stubGlobal('window',{dispatchEvent});
  try{
    for(let i=0;i<4;i++)expect(friendlyError({code:'auth/invalid-credential'},undefined,count)).toContain('BS-SEC-01');
    friendlyError({code:'auth/internal-error'},undefined,count);
    expect(dispatchEvent).not.toHaveBeenCalled();
    friendlyError({code:'auth/invalid-credential'},undefined,count);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent.mock.calls[0][0].detail).toEqual({code:'SEC-01',ticket:'',login:true});
  }finally{vi.unstubAllGlobals();}
});

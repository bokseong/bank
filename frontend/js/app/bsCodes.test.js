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

it('로그인 단계별 실패와 5회 경고를 구분하고 진단에는 원문을 남기지 않는다',()=>{
  let saved='';
  const dispatchEvent=vi.fn(), count=loginCounter();
  vi.stubGlobal('window',{dispatchEvent});
  vi.stubGlobal('localStorage',{getItem:()=>saved,setItem:(_,v)=>{saved=v;}});
  vi.useFakeTimers();
  try {
    const fail=(stage,error={})=>friendlyError({message:'private',...error},undefined,count,stage);
    for(const [stage,code] of Object.entries({email:'07',signup:'08',google:'04',github:'04',
      password:'21',challenge:'35',device:'35',verify:'35',token:'35',reset:'73'})){
      expect(fail(stage)).toContain('BS-SEC-'+code);
    }
    expect(fail('device',{name:'NotAllowedError'})).toContain('SEC-34');
    expect(fail('password',{bsCode:'SEC-22'})).toContain('SEC-22');
    expect(fail('password',{bsCode:'SEC-23'})).toContain('SEC-23');
    expect(fail('signup',{code:'auth/email-already-in-use'})).toContain('SEC-01');
    expect(fail('email',{code:'auth/too-many-requests'})).toContain('SEC-05');
    expect(fail('email',{code:'auth/invalid-email'})).toContain('SEC-06');
    for(let i=0;i<3;i++)fail('google');
    expect(dispatchEvent).not.toHaveBeenCalled();
    fail('google');
    expect(dispatchEvent.mock.calls[0][0].detail).toMatchObject({stage:'google',code:'SEC-04'});
    expect(saved).not.toContain('private');
    expect(JSON.parse(saved).filter(r=>r.reason==='google:SEC-04')).toEqual([
      {minute:Math.floor(Date.now()/60000),area:'auth',reason:'google:SEC-04'}
    ]);
  } finally {vi.useRealTimers();vi.unstubAllGlobals();}
});

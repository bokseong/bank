import {it,expect} from 'vitest';
import {friendlyError} from '../domain';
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

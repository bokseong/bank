import {expect,it} from 'vitest';
import {operatorGateKey} from '../../public/operator-login.js';

it('keeps the normal flow for non-operators and for disabled policy',()=>{
  const user={uid:'u'}, policy={enabled:true,version:'v'};
  for (const role of ['member','student','teacher','booth_rep','class_rep'])
    expect(operatorGateKey(user,{role,status:'active'},policy)).toBe('');
  for (const role of ['admin1','admin','admin2','field_admin','admin3','deposit_checker']) {
    const profile={role,status:'active'};
    expect(operatorGateKey(user,profile)).toBe('');
    expect(operatorGateKey(user,profile,{...policy,enabled:false})).toBe('');
    const key=operatorGateKey(user,profile,policy);
    expect(key).toBeTruthy();
    expect(operatorGateKey(user,profile,{...policy,version:'new'})).not.toBe(key);
    expect(operatorGateKey({uid:'other'},profile,policy)).not.toBe(key);
  }
});

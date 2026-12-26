import {isIP} from 'node:net';

// Keep the approved identifiers separate from the anonymous access events.
export const identityDeadline=Date.parse('2026-12-31T00:00:00+09:00');
export function accessIdentity(auth,member,ip,at){
  if(at>=identityDeadline) return null;
  return {
    userUid:auth.uid,
    userName:typeof member.name==='string'?member.name.slice(0,80):null,
    accessEmail:typeof auth.token.email==='string'?auth.token.email.slice(0,320):null,
    accessIp:isIP(ip||'')?ip:null
  };
}

// Cache only completed cleanup, never member data. A cold start rechecks RTDB.
const completed=new WeakSet();
export async function purgeAccessIdentities(rt,now){
  if(now<identityDeadline || completed.has(rt)) return;
  const root=rt.ref('audit/access');
  // Repeat during the first hour for writes in flight. Retry after any missed schedule.
  const finalSweep=identityDeadline+3600000;
  const done=now>=finalSweep && (await root.child('purgedAt').get()).val()>=finalSweep;
  if(!done) await root.update({identities:null,purgedAt:now});
  if(now>=finalSweep) completed.add(rt);
}

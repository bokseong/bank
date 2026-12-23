import {isIP} from 'node:net';

// Keep the approved identifiers separate from the anonymous access events.
export const identityDeadline=Date.parse('2026-12-30T00:00:00+09:00');
export function accessIdentity(auth,member,ip,at){
  if(at>=identityDeadline) return null;
  return {
    userUid:auth.uid,
    userName:typeof member.name==='string'?member.name.slice(0,80):null,
    accessEmail:typeof auth.token.email==='string'?auth.token.email.slice(0,320):null,
    accessIp:isIP(ip||'')?ip:null
  };
}

export async function purgeAccessIdentities(rt,now){
  if(now<identityDeadline) return;
  const root=rt.ref('audit/access');
  // Repeat during the first hour for writes in flight. Retry after any missed schedule.
  if(now>=identityDeadline+3600000 && (await root.child('purgedAt').get()).exists()) return;
  await root.update({identities:null,purgedAt:now});
}

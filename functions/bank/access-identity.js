import {isIP} from 'node:net';

// Keep the approved identifiers separate from the anonymous access events.
export function accessIdentity(auth,member,ip){
  return {
    userUid:auth.uid,
    userName:typeof member.name==='string'?member.name.slice(0,80):null,
    accessEmail:typeof auth.token.email==='string'?auth.token.email.slice(0,320):null,
    accessIp:isIP(ip||'')?ip:null
  };
}

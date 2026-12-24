import {createHash} from 'node:crypto';
import {FieldValue,getFirestore} from 'firebase-admin/firestore';
import {isProtectedAccount,isRootUid} from './bank-roles.js';
import {readProfile} from './profile-path.js';
import {codes,validCode} from './bs-codes.js';

const digest=text=>createHash('sha256').update(text).digest('hex');
export const windowRef=(db,uid)=>db.collection('users/_directory/errorWindows').doc(digest(uid));
const seconds=600;
// Outages, contention and rate limits are not the member's doing. Suspend only for repeated sign-in or session failures.
const suspends=code=>code?.startsWith('SEC-')===true && codes[code][0]>=2;

export function serverErrorCode(error){
  const key=error?.details?.bsCode;
  if(validCode(key))return key;
  if(error?.details?.reason==='passkey_session_invalid')return 'SEC-32';
  if(error?.code==='resource-exhausted'||error?.code===8)return 'SYS-02';
  if(['unavailable','deadline-exceeded'].includes(error?.code))return 'SYS-01';
  if(['internal','unknown','data-loss'].includes(error?.code))return 'SYS-11';
  if(error instanceof Error && !error.code)return 'SYS-99';
  return null;
}

// Only the verified caller's own account is eligible. The client cannot submit a code or a target.
export async function countFailure(auth,browser,error,now=Date.now()){
  const code=serverErrorCode(error);
  if(!suspends(code)||!auth?.uid||auth.token?.email_verified!==true||
    typeof browser!=='string'||!/^[a-f0-9]{32}$/.test(browser))return false;
  const uid=auth.uid;
  if(await isRootUid(uid))return false;
  const db=getFirestore(),ref=windowRef(db,uid),device=digest(uid+':'+browser);
  return db.runTransaction(async tx=>{
    const user=await readProfile(db,uid,tx);
    if(!user.exists||user.get('status')!=='active'||user.get('withdrawalId')||
      isProtectedAccount('',uid,user.data()))return false;
    const snap=await tx.get(ref);
    const hits=(snap.get('hits')||[]).filter(hit=>now-hit.at<seconds*1000);
    hits.push({at:now,device});
    if(hits.filter(hit=>hit.device===device).length<3){
      tx.set(ref,{hits:hits.slice(-64)});
      return false;
    }
    tx.delete(ref);
    tx.update(user.ref,{status:'suspended',adminChangeAt:FieldValue.serverTimestamp(),
      updatedAt:FieldValue.serverTimestamp(),updatedBy:FieldValue.delete(),
      workBooth:FieldValue.delete(),boothSession:FieldValue.delete(),boothChallenge:FieldValue.delete()});
    tx.set(db.doc('reservation/council/bankAccess/'+uid),{unifiedAdmin:false},{merge:true});
    return true;
  });
}

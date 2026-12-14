import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';

export async function operatorAction(action, data={}) {
  const call = httpsCallable(functions,'operatorVerification',{limitedUseAppCheckTokens:true});
  return (await call({action,...data})).data;
}

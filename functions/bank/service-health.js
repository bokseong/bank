import {HttpsError} from 'firebase-functions/v2/https';
import { onCall } from './verified-call.js';
import {getDatabase,ServerValue} from 'firebase-admin/database';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';

// Only a manual production deployment can include this marker.
const warm=existsSync(new URL('./festival-warm.flag',import.meta.url));
const buckets=new Map();
export function burstAllowed(key,limit,now=Date.now()){
  const bucket=buckets.get(key);
  if(!bucket||now>=bucket.until){
    if(buckets.size>=5000)buckets.delete(buckets.keys().next().value);
    buckets.set(key,{until:now+10000,n:1});
    return true;
  }
  return ++bucket.n<=limit;
}

// Shared cooldown for costly full scans. A failed or duplicated scan never affects the ledger.
export async function reserveScan(db){
  const ref=db.doc('info/internal/operations/manualScan');
  await db.runTransaction(async tx=>{
    const prior=await tx.get(ref),now=Date.now();
    if(now-(prior.get('at')||0)<30000)throw new HttpsError('resource-exhausted','정산 검사는 30초에 한 번 실행할 수 있습니다.');
    tx.set(ref,{at:now});
  });
}

const serverErrors=new Set(['internal','unknown','unavailable','aborted','deadline-exceeded','data-loss','resource-exhausted']);
export function operationalCall(name,options,handler){
  const hot=['processOrderPayment','payReservationCheckout','createTopUpOrderV2'].includes(name);
  return onCall({...options,...(hot?{minInstances:warm?1:0}:{})},async request=>{
    const uid=request.auth?.uid;
    if(!uid)return handler(request);
    const action=request.data?.action;
    // Limit noisy reads and new applications. Do not throttle settlement, deposit ingestion or retries of payments.
    const group=name==='festivalDesk' && ['own','queue','choices'].includes(action)?'queueRead':name;
    const max={queueRead:30,createTopUpOrderV2:10,claimQueuedTopUpOrderV2:20,getReservationCheckout:20}[group];
    if(max && !burstAllowed(group+':'+uid,max))
      throw new HttpsError('resource-exhausted','요청이 많습니다. 10초 후 다시 시도하세요.');
    const start=Date.now();
    let failed=false;
    try{return await handler(request);}
    catch(error){
      failed=!(error instanceof HttpsError) || serverErrors.has(error.code);
      throw error;
    }finally{
      if(process.env.FUNCTIONS_EMULATOR!=='true' && !process.env.FIRESTORE_EMULATOR_HOST){
        // Only aggregates; no account, order, exception text, or request data.
        const elapsed=Date.now()-start;
        await recordHealth(name,failed,elapsed).catch(()=>console.warn('service_metric_unavailable',name));
      }
    }
  });
}

async function recordHealth(name,failed,elapsed){
  const add=ServerValue.increment(1);
  const path='internal/serviceHealth/minutes/'+Math.floor(Date.now()/60000)+'/'+name;
  let timer;
  try{
    await Promise.race([
      getDatabase().ref(path).update({total:add,...(failed&&{errors:add}),...(elapsed>=3000&&{slow:add})}),
      new Promise(resolve=>{timer=setTimeout(resolve,150);})
    ]);
  }finally{clearTimeout(timer);}
}

export function summarize(minutes){
  const stats={};
  for(const slice of Object.values(minutes))for(const [name,row] of Object.entries(slice)){
    const out=stats[name]??={total:0,errors:0,slow:0};
    for(const k of Object.keys(out))out[k]+=row[k]||0;
  }
  const issues=Object.entries(stats).filter(([,r])=>
    (r.errors>=3 && r.errors/r.total>=0.05)||(r.slow>=5 && r.slow/r.total>=0.2)).map(([key])=>key).sort();
  return {stats,issues};
}

export async function checkServiceHealth(db,alert){
  const ref=getDatabase().ref('internal/serviceHealth'),now=Date.now(),minute=Math.floor(now/60000);
  const window=ref.child('minutes').orderByKey();
  const [recent,old,prior]=await Promise.all([
    window.startAt(String(minute-5)).endAt(String(minute-1)).get(),
    window.endAt(String(minute-61)).limitToFirst(120).get(),ref.child('notice').get()
  ]);
  const report={...summarize(recent.val()||{}),at:now};
  const changes={report};
  old.forEach(row=>{changes['minutes/'+row.key]=null;});
  await ref.update(changes);
  if(!report.issues.length)return;
  const signature=createHash('sha256').update(report.issues.join(',')).digest('hex');
  const notice=prior.val();
  if(notice?.signature===signature && now-notice.at<1800000)return;
  const result=await alert(db,'health-'+Math.floor(now/1800000),[],true);
  if(!result.failed)await ref.child('notice').set({signature,at:now});
}

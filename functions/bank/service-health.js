import {validLoginIssue} from './bs-codes.js';
import {serviceFailure,tryIncident} from './incidents.js';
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

    const start=Date.now();
    let failed=false,limited=false;
    try{
      if(max && !burstAllowed(group+':'+uid,max))
        throw new HttpsError('resource-exhausted','요청이 많습니다. 10초 후 다시 시도하세요.');
      return await handler(request);
    }
    catch(error){
      limited=error.code==="resource-exhausted" || error.code===8;
      failed=!(error instanceof HttpsError) || serverErrors.has(error.code);
      // Never report a failure in the incident reader as another incident.
      if(failed && !limited && name!=='listActivityLogs' && error?.code!=='aborted' &&
        (!(error instanceof HttpsError) || ['internal','unknown','data-loss','unavailable'].includes(error.code) ||
          (error.code==='deadline-exceeded' && ['processOrderPayment','payReservationCheckout'].includes(name)))){
        throw await serviceFailure(name,error,request.auth.token?.role);
      }
      throw error;
    }finally{
      if(process.env.FUNCTIONS_EMULATOR!=='true' && !process.env.FIRESTORE_EMULATOR_HOST){
        // Only aggregates; no account, order, exception text, or request data.
        const elapsed=Date.now()-start;
        await recordHealth(name,failed,elapsed,limited).catch(()=>console.warn('service_metric_unavailable',name));
      }
    }
  });
}

async function recordHealth(name,failed,elapsed,limited){
  const add=ServerValue.increment(1);
  const path='internal/serviceHealth/minutes/'+Math.floor(Date.now()/60000)+'/'+name;
  let timer;
  try{
    await Promise.race([
      getDatabase().ref(path).update({total:add,...(limited&&{limited:add}),...(failed&&{errors:add}),...(elapsed>=3000&&{slow:add})}),
      new Promise(resolve=>{timer=setTimeout(resolve,150);})
    ]);
  }finally{clearTimeout(timer);}
}

export function summarize(minutes){
  const stats={};
  for(const slice of Object.values(minutes))for(const [name,row] of Object.entries(slice)){
    const out=stats[name]??={total:0,errors:0,slow:0,limited:0};
    for(const k of Object.keys(out))out[k]+=row[k]||0;
  }
  const issues=Object.entries(stats).filter(([,r])=>
    (r.errors>=3 && r.errors/r.total>=0.05)||(r.slow>=5 && r.slow/r.total>=0.2)).map(([key])=>key).sort();
  return {stats,issues};
}

// Untrusted browser observations, separate from server failures and alert thresholds.
export async function recordClientIssues(uid, rows, now=Date.now()) {
  if (!Array.isArray(rows) || !rows.length || rows.length>20 || !burstAllowed("diagnostics:"+uid,1,now)) return false;
  const minute=Math.floor(now/60000);
  const changes={};
  for (const row of rows) {
    if (!Number.isInteger(row?.minute) || row.minute<=minute-2880 || row.minute>minute+1) continue;
    if (row.area==="auth") {
      if (!validLoginIssue(row.reason)) continue;
    } else if (!["admin","login","site"].includes(row.area) ||
               !["denied","throttled","recaptcha","network","other"].includes(row.reason)) continue;
    changes[row.minute+"/"+row.area+"/"+row.reason]=ServerValue.increment(1);
  }
  if (!Object.keys(changes).length) return false;
  await getDatabase().ref("internal/serviceHealth/clientIssues").update(changes);
  return true;
}

export async function serviceReport(now=Date.now()) {
  const ref=getDatabase().ref("internal/serviceHealth"), minute=Math.floor(now/60000);
  const [report,hour,issues]=await Promise.all([
    ref.child("report").get(),
    ref.child("minutes").orderByKey().startAt(String(minute-60)).endAt(String(minute-1)).get(),
    ref.child("clientIssues").orderByKey().startAt(String(minute-2879)).limitToLast(60).get()
  ]);
  const recent=[];
  issues.forEach(snapshot=>{
    for (const [area,counts] of Object.entries(snapshot.val())) {
      for (const [reason,count] of Object.entries(counts)) recent.push({at:Number(snapshot.key)*60000,area,reason,count});
    }
  });
  return {...(report.val()||{}),hour:summarize(hour.val()||{}).stats,recent:recent.reverse().slice(0,30)};
}

export async function checkServiceHealth(db,alert){
  const ref=getDatabase().ref('internal/serviceHealth'),now=Date.now(),minute=Math.floor(now/60000);
  const window=ref.child('minutes').orderByKey();
  const [recent,old,prior,expired]=await Promise.all([
    window.startAt(String(minute-5)).endAt(String(minute-1)).get(),
    window.endAt(String(minute-61)).limitToFirst(120).get(),ref.child('notice').get(),
    ref.child('clientIssues').orderByKey().endAt(String(minute-2880)).limitToFirst(120).get()
  ]);
  const report={...summarize(recent.val()||{}),at:now};
  // Reuse the existing per-minute buckets, never trust browser reports as server failures.
  const bursts=Object.entries(recent.val()||{}).filter(([key,rows])=>
    Object.values(rows).reduce((n,row)=>n+(row.limited||0),0)>=10);
  for(const [key,rows] of bursts){
    const claim=await ref.child('limitedNotice').transaction(last=>Number(last||0)<Number(key)?Number(key):undefined);
    if(claim.committed)await tryIncident('SYS-02','requestLimits',{
      count:Object.values(rows).reduce((n,row)=>n+(row.limited||0),0),httpStatus:429
    });
  }
  const changes={report};
  old.forEach(row=>{changes['minutes/'+row.key]=null;});
  expired.forEach(row=>{changes['clientIssues/'+row.key]=null;});
  await ref.update(changes);
  if(!report.issues.length)return;
  const signature=createHash('sha256').update(report.issues.join(',')).digest('hex');
  const notice=prior.val();
  if(notice?.signature===signature && now-notice.at<1800000)return;
  const result=await alert(db,'health-'+Math.floor(now/1800000),[],true);
  if(!result.failed)await ref.child('notice').set({signature,at:now});
}

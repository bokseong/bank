import { GoogleAuth } from 'google-auth-library';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import * as bank from '../functions/bank/index.js';
import * as reservations from '../functions/reservation/index.js';

const location = 'projects/hs-bokseong/locations/asia-northeast3';
const endpoints = Object.entries({...bank,...reservations});
const auth = new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});

export function verifyManifest() {
  if (!bank.releaseStudentId?.__endpoint?.callableTrigger) throw Error('Missing releaseStudentId callable');
  const timer=bank.expireTopupOffer?.__endpoint;
  const runtime=bank.topupQueueChanged?.__endpoint?.serviceAccountEmail;
  // A Firebase RESET_VALUE is truthy but silently selects the default compute account.
  const unset=endpoints.filter(([,handler])=>{
    const account=handler.__endpoint?.serviceAccountEmail;
    return typeof account!=='string' || !account.endsWith('@hs-bokseong.iam.gserviceaccount.com');
  }).map(([name])=>name);
  if (unset.length) throw Error('Missing explicit runtime identity: '+unset.join(', '));
  if (!runtime || timer?.serviceAccountEmail!==runtime ||
      !timer.taskQueueTrigger?.invoker?.includes(runtime)) throw Error('Inconsistent expiry task identity');
}

export async function verifyTask(get,name,expected) {
  const base='cloudtasks.googleapis.com/v2/'+location+'/queues/'+name;
  const [queue,policy]=await Promise.all([get(base),get(base+':getIamPolicy','POST')]);
  if(queue.state!=='RUNNING') throw Error(name+' queue not running');
  const allowed=(policy.bindings||[]).filter(b=>b.role==='roles/cloudtasks.enqueuer'&&!b.condition).flatMap(b=>b.members);
  if(!allowed.includes('serviceAccount:'+expected) || allowed.some(v=>['allUsers','allAuthenticatedUsers'].includes(v)))
    throw Error(name+' queue enqueuer policy');
}

export async function verify(get) {
  verifyManifest();
  const [functions,services,jobs] = await Promise.all([
    get('cloudfunctions.googleapis.com/v2/'+location+'/functions?pageSize=500'),
    get('run.googleapis.com/v2/'+location+'/services?pageSize=200'),
    get('cloudscheduler.googleapis.com/v1/'+location+'/jobs?pageSize=100'),
  ]);
  if ([functions,services,jobs].some(result=>result.nextPageToken)) throw Error('Incomplete deployment inventory');
  const errors=[];
  const checks=[];
  for (const [name,handler] of endpoints) {
    const spec=handler.__endpoint;
    const expected=spec.serviceAccountEmail;
    // RTDB events run in the database region. Verify that service with the same checks.
    const region=spec.region?.[0] || 'asia-northeast3';
    const targetLocation='projects/hs-bokseong/locations/'+region;
    const path=targetLocation+'/functions/'+name;
    const fn=targetLocation===location ? functions.functions?.find(f=>f.name===path)
      : await get('cloudfunctions.googleapis.com/v2/'+path);
    const run=targetLocation===location ? services.services?.find(s=>s.name===fn?.serviceConfig?.service)
      : fn?.serviceConfig?.service && await get('run.googleapis.com/v2/'+fn.serviceConfig.service);
    const problem=reason=>errors.push(name+' '+reason);
    if (!fn || fn.state!=='ACTIVE' || !run || run.terminalCondition?.state!=='CONDITION_SUCCEEDED' ||
        run.latestReadyRevision!==run.latestCreatedRevision) {
      problem('not ready');
      continue;
    }
    if (!expected || fn.serviceConfig.serviceAccountEmail!==expected || run.template.serviceAccount!==expected) problem('runtime identity');
    if (spec.eventTrigger && fn.eventTrigger?.serviceAccountEmail!==expected) problem('Eventarc identity');
    if (spec.taskQueueTrigger) checks.push(()=>verifyTask(get,name,expected));
    if (spec.scheduleTrigger) {
      const job=jobs.jobs?.find(j=>j.name===location+'/jobs/firebase-schedule-'+name+'-asia-northeast3');
      const target=job?.httpTarget;
      const urls=[fn.serviceConfig.uri, 'https://asia-northeast3-hs-bokseong.cloudfunctions.net/'+name];
      if (job?.state!=='ENABLED' || job.schedule!==spec.scheduleTrigger.schedule || job.timeZone!==spec.scheduleTrigger.timeZone ||
          target?.httpMethod!=='POST' || target.oidcToken?.serviceAccountEmail!==expected ||
          !urls.includes(target.uri.replace(/\/$/,'')) || (target.oidcToken.audience && target.oidcToken.audience!==target.uri)) problem('Scheduler configuration');
    }
    const internal=!!(spec.eventTrigger || spec.scheduleTrigger || spec.taskQueueTrigger);
    checks.push(async()=>{
      const iam=await get('run.googleapis.com/v2/'+run.name+':getIamPolicy');
      const invokers=(iam.bindings||[]).filter(b=>b.role==='roles/run.invoker' && !b.condition).flatMap(b=>b.members);
      if (!invokers.includes(internal?'serviceAccount:'+expected:'allUsers') ||
          (internal && invokers.some(v=>['allUsers','allAuthenticatedUsers'].includes(v)))) problem('invoker policy');
    });
  }
  for(let i=0;i<checks.length;i+=6) await Promise.all(checks.slice(i,i+6).map(check=>check()));
  if(errors.length) throw Error(errors.join(', '));
  console.log('Verified '+endpoints.length+' functions, Cloud Run policies, Eventarc, Tasks and Scheduler');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url && process.argv.includes('--offline')) {
  verifyManifest();
  console.log('Verified local function manifest');
} else if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const client=await auth.getClient();
  const get=async (path,method='GET')=>{
    try { return (await client.request({url:'https://'+path,method,timeout:15000})).data; }
    catch(error) {throw Error(path.split('/')[0]+' HTTP '+(error.response?.status || 'unavailable'));}
  };
  for(let attempt=1;attempt<=4;attempt++){
    try {await verify(get);break;}
    catch(error) {
      console.error(error.message);
      if(attempt===4) process.exitCode=1;
      else await delay(20000);
    }
  }
}

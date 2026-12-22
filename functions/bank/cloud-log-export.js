import {isIP} from 'node:net';
import {identityDeadline} from './access-identity.js';
import {createHash} from 'node:crypto';
import {getApp} from 'firebase-admin/app';
import {HttpsError} from 'firebase-functions/v2/https';

const project='hs-bokseong';
const view='projects/'+project+'/locations/global/buckets/_Default/views/festival-runtime-export';
const fields='nextPageToken,entries(timestamp,severity,resource(type,labels),httpRequest(status,requestMethod,requestUrl,latency,remoteIp))';
const digest=value=>createHash('sha256').update(value).digest('hex');
const levels=new Set(['DEFAULT','DEBUG','INFO','NOTICE','WARNING','ERROR','CRITICAL','ALERT','EMERGENCY']);

async function listEntries(body){
  if(process.env.FUNCTIONS_EMULATOR || process.env.GCLOUD_PROJECT!==project)
    throw new Error('Cloud Logging unavailable');
  const credential=await getApp().options.credential.getAccessToken();
  const response=await fetch('https://logging.googleapis.com/v2/entries:list?fields='+encodeURIComponent(fields),{
    method:'POST',headers:{Authorization:'Bearer '+credential.access_token,'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(25000)
  });
  if(!response.ok) throw new Error('Cloud Logging unavailable');
  return response.json();
}

function httpDetails(http={},service){
  let path=null;
  try{
    // Export only the service route, never arbitrary path parameters.
    const route=new URL(http.requestUrl).pathname;
    const first=route.split('/')[1];
    path=route==='/'?'/':first && first.toLowerCase()===service?.toLowerCase()
      ? '/'+first+(route.slice(first.length+1)?'/[redacted]':'') : '/[redacted]';
  }catch{ /* Non-HTTP entries have no request URL. */ }
  const method=['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(http.requestMethod)?http.requestMethod:null;
  const latency=/^\d+(?:\.\d{1,9})?s$/.test(http.latency||'')?Math.round(parseFloat(http.latency)*1000):null;
  const ip=Date.now()<identityDeadline && isIP(http.remoteIp||'')?http.remoteIp:null;
  return {method,path,latency,ip};
}

export async function cloudPage(job,continuation,list=listEntries){
  // Keep the opaque continuation in browser memory only. Bind it to the authorized export.
  if(job.cursor ? typeof continuation!=='string' || digest(continuation)!==job.cursor.hash : continuation!=null)
    throw new HttpsError('invalid-argument','로그 조회 순서를 확인하세요.');
  const end=job.until, start=job.start??end-86400000;
  const filter=[
    'resource.labels.project_id="'+project+'"',
    '(resource.type="cloud_run_revision" OR resource.type="cloud_function")',
    'timestamp>="'+new Date(start).toISOString()+'"',
    'timestamp<="'+new Date(end).toISOString()+'"'
  ].join(' AND ');
  try{
    const result=await list({resourceNames:[view],filter,orderBy:'timestamp desc',pageSize:1000,pageToken:continuation});
    const rows=[];
    for(const entry of result.entries||[]){
      const {type,labels}=entry.resource||{};
      if(labels?.project_id!==project || !['cloud_function','cloud_run_revision'].includes(type)) continue;
      const at=Date.parse(entry.timestamp);
      if(!Number.isFinite(at) || at<start || at>end) continue;
      const name=type==='cloud_function'?labels.function_name:labels.service_name;
      const status=entry.httpRequest?.status;
      rows.push({at,...httpDetails(entry.httpRequest,name),service:/^[a-zA-Z0-9_-]{1,128}$/.test(name||'')?name:'-',
        severity:levels.has(entry.severity)?entry.severity:'DEFAULT',
        status:Number.isInteger(status) && status>=100 && status<=599 ? status : null});
    }
    const next=result.nextPageToken;
    if(next && next===continuation) throw new Error('Repeated page');
    return {rows,next:next?{hash:digest(next)}:null,continuation:next};
  }catch{
    throw new HttpsError('unavailable','Cloud Logging 조회에 실패했습니다. 조회 권한과 사용량을 확인한 후 다시 시도하세요.');
  }
}

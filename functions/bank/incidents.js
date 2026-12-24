import {randomInt} from 'node:crypto';
import {getDatabase} from 'firebase-admin/database';
import {HttpsError} from 'firebase-functions/v2/https';
import {auditTimeKst} from './audit-details.js';
import {codes,label,ticketPattern,states,validCode} from './bs-codes.js';
import {isRootUid,normalizeRole} from './bank-roles.js';

const letters='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const block=()=>Array.from({length:4},()=>letters[randomInt(letters.length)]).join('');
const entries='audit/errors/entries';
const functionsByCode={
  'PAY-90':['processOrderPayment','payReservationCheckout'],
  'PAY-21':['respondPaymentReversal','requestReservationRefund'],
  'PAY-41':['claimQueuedTopUpOrderV2','createTopUpOrderV2','confirmTopUpOrderV2','resolveTopUpReviewV2'],
  'PAY-52':['ingestDepositNotificationV2'],
  'EVT-30':['festivalDesk','saveFestivalBooth','setFestivalBoothManager']
};
export function serviceCode(name){
  return Object.keys(functionsByCode).find(key=>functionsByCode[key].includes(name)) || 'SYS-11';
}

// Only trusted server call sites supply the code and function. Never pass request or exception objects.
export async function recordIncident(code,name,{httpStatus,role,count=1,at=Date.now(),external=false}={},rt=getDatabase()){
  role=normalizeRole(role);
  if(!validCode(code) || !/^[A-Za-z0-9_]{1,64}$/.test(name)) throw Error('invalid incident');
  const level=codes[code][0];
  const row={code:'BS-'+code,level,at,atKst:auditTimeKst(at),source:'backend',functionName:name,
    count,status:'open',codeAt:code+'/'+at,stateAt:'open/'+at,
    ...(external && {external:true}),
    ...(['admin1','support','council','member','teacher','booth_rep','deposit_checker'].includes(role)&&{role}),
    ...(Number.isInteger(httpStatus)&&httpStatus>=400&&httpStatus<=599&&{httpStatus})};
  for(let i=0;i<4;i++){
    const ticket=block()+'-'+block();
    const {committed}=await rt.ref(entries+'/'+ticket).transaction(prior=>prior==null?row:undefined);
    if(committed) return ticket;
  }
  throw Error('incident id unavailable');
}

// A failed reporting channel must not change a business error or cause a second payment.
export async function tryIncident(code,name,options){
  let timer;
  try{
    return await Promise.race([recordIncident(code,name,options),new Promise(resolve=>{timer=setTimeout(resolve,1800);})]);
  }catch{ console.warn('incident_unavailable'); }
  finally{clearTimeout(timer);}
}

export async function serviceFailure(name,error,role){
  const code=serviceCode(name);
  const known=error instanceof HttpsError;
  const ticket=await tryIncident(code,name,{httpStatus:known?error.httpErrorCode.status:500,role});
  return new HttpsError(known?error.code:'internal',known?error.message:codes[code][1],
    {...(known && error.details && typeof error.details==='object'?error.details:{}),bsCode:code,...(ticket&&{ticket})});
}

export const incidentNotice=(code,ticket)=>({
  title:label(code),body:codes[code][1]+' · 문의 '+ticket,page:'admin.html?ticket='+ticket+'#errors'
});

// Called only for newly committed entries. Claim a notice once across concurrent instances.
export async function notifyIncident(rt,ticket,row,send){
  const code=row?.code?.slice(3);
  if(!validCode(code)||!ticketPattern.test(ticket)||row.external||row.level<2)return;
  const muted=(await rt.ref('internal/errorPolicy/muted').get()).val();
  if(row.level<4 && muted===true)return;
  const key=row.level===4?ticket:code;
  const gate=rt.ref('internal/errorNotices/'+key);
  const result=await gate.transaction(old=>{
    if(old?.ticket===ticket)return;
    if(old && row.at-old.at<300000)return {...old,count:(old.count||1)+row.count};
    return {at:row.at,ticket,count:row.count};
  });
  if(!result.committed||result.snapshot.val()?.ticket!==ticket)return;
  await send(incidentNotice(code,ticket));
}

const invalid=()=>{throw new HttpsError('invalid-argument','조회 조건을 확인하세요.');};
function present(snap){
  const {code,at,atKst,count,level,functionName,role,httpStatus,status,resolvedAt}=snap.val();
  return {ticket:snap.key,code,at,atKst,count,level,functionName,role:role||null,httpStatus:httpStatus||null,status,resolvedAt:resolvedAt||null};
}

export async function manageIncidents(rt,uid,{ticket,code,status,action,muted}){
  const ref=rt.ref(entries);
  if(action==='policy'){
    if(!await isRootUid(uid))throw new HttpsError('permission-denied','절대 관리자 전용입니다.');
    const policy=rt.ref('internal/errorPolicy/muted');
    if(typeof muted==='boolean')await policy.set(muted);
    return {muted:(await policy.get()).val()===true};
  }
  if(ticket!==undefined && (typeof ticket!=='string'||!ticketPattern.test(ticket)))invalid();
  if(status!==undefined && (typeof status!=='string'||!Object.hasOwn(states,status)))invalid();
  if(action==='update'){
    if(!ticket||!status)invalid();
    const item=ref.child(ticket);
    // The first callback can see a cold cache. Returning null lets RTDB
    // compare on the server and retry with the stored row, without creating one.
    const result=await item.transaction(old=>old?{...old,status,stateAt:status+'/'+old.at,
      resolvedAt:status==='resolved'?Date.now():null}:null);
    if(!result.committed||!result.snapshot.exists())invalid();
    return {rows:[present(result.snapshot)]};
  }
  if(action!=='list')invalid();
  if(ticket){
    const item=await ref.child(ticket).get();
    return {rows:item.exists()?[present(item)]:[]};
  }
  if(code!==undefined && !validCode(code))invalid();
  const field=code?'codeAt':status?'stateAt':'at',prefix=code||status;
  let query=ref.orderByChild(field);
  if(prefix)query=query.startAt(prefix+'/').endAt(prefix+'/~');
  const rows=[];
  (await query.limitToLast(50).get()).forEach(item=>{rows.push(present(item));});
  return {rows:rows.reverse()};
}

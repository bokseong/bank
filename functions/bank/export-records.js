import {isRootUid} from './bank-roles.js';
import {cloudPage} from './cloud-log-export.js';
import {burstAllowed} from './service-health.js';
import {FieldPath, Timestamp} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {randomUUID} from 'node:crypto';
import {withAuditDetails} from './audit-details.js';

const limit=200;
// Read both generations concurrently, merge in this order so the current record wins.
export async function readAuditRows(rt,source,range,size){
  const paths=source==='payments'?['paymentLogs','audit/transactions/payments']:['audit/'+source+'/entries'];
  const snapshots=await Promise.all(paths.map(path=>range(rt.ref(path)).limitToLast(size+1).get()));
  const rows=new Map();
  for(const snap of snapshots) snap.forEach(child=>{rows.set(child.key,child.val());});
  return rows;
}
const sales=['payment','reservation_payment','external_payment'];
const refunds=['refund','cancellation'];
const types={sales,refunds,credits:['topup','adjustment','topup_correction'],summary:[...sales,...refunds],ledger:null};
const logs=['operations','transactions','reservations','payments','access'];
const fail=(message,code='invalid-argument')=>{throw new HttpsError(code,message);};
function day(text){
  if(!text) return null;
  const ms=Date.parse(text+'T00:00:00+09:00');
  if(!/^\d{4}-\d\d-\d\d$/.test(text) || !Number.isFinite(ms) || new Date(ms+32400000).toISOString().slice(0,10)!==text)
    fail('날짜를 확인하세요.');
  return ms;
}
function filters(data){
  const {report,from='',to='',studentId='',boothId=''}=data;
  if(!Object.hasOwn(types,report) && ![...logs,'all','reads','combined','cloud'].includes(report)) fail('기록 종류를 선택하세요.');
  if(![from,to,studentId,boothId].every(v=>typeof v==='string') ||
    (studentId && !/^\d{4}$/.test(studentId)) || (boothId && !/^[\w-]{1,128}$/.test(boothId)) ||
    (from && to && from>to)) fail('조회 조건을 확인하세요.');
  day(from);day(to);
  if(report==='cloud' && (studentId || boothId)) fail('클라우드 로그에는 사용자·부스 조건을 사용할 수 없습니다.');
  return {report,from,to,studentId,boothId,minimal:report==='cloud'||data.minimal===true};
}
function sources(report){
  if(report==='combined') return ['ledger',...logs];
  if(report==='all') return logs;
  if(report==='reads') return ['operations'];
  return Object.hasOwn(types,report)?['ledger']:[report];
}

async function ledgerPage(db,job){
  let query=db.collection('bank/ledger/transactions')
    .select('type','amount','cashAmount','subsidyAmount','payerUid','boothUid','boothName','uid','processedBy',
      'reservationId','reservationNo','orderId','checkoutId','topUpOrderId','originalTransactionId','memo','createdAt')
    .where('createdAt','<=',Timestamp.fromMillis(job.until));
  if(job.start!=null) query=query.where('createdAt','>=',Timestamp.fromMillis(job.start));
  if(types[job.report]) query=query.where('type','in',types[job.report]);
  query=query.orderBy('createdAt','desc').orderBy(FieldPath.documentId(),'desc');
  if(job.cursor){
    const {seconds,nanos,key}=job.cursor;
    query=query.startAfter(new Timestamp(seconds,nanos),key);
  }
  const page=await query.limit(limit+1).get();
  const rows=page.docs.slice(0,limit).map(doc=>{
    const {createdAt,...data}=doc.data();
    if(data.processedBy?.startsWith('collector:')) data.processedBy='collector';
    return {...data,id:doc.id,transactionId:doc.id,at:createdAt.toMillis()};
  });
  const last=page.docs[limit-1], at=last?.get('createdAt');
  return {rows,next:page.size>limit?{seconds:at.seconds,nanos:at.nanoseconds,key:last.id}:null};
}

async function logPage(rt,job,source){
  const payments=source==='payments', access=source==='access';
  if(access && job.boothId) return {rows:[],next:null};
  const merged=await readAuditRows(rt,source,ref=>{
    let query=access?ref.orderByKey():ref.orderByChild('at');
    if(job.start!=null) query=query.startAt(access?job.start+'-':job.start);
    if(access) return job.cursor?query.endBefore(job.cursor.key):query.endAt(job.until+'-~');
    return job.cursor?query.endBefore(job.cursor.at,job.cursor.key):query.endAt(job.until);
  },limit);
  // A single RTDB snapshot is already ordered by timestamp and key.
  const ordered=Array.from(merged,([id,{cursor,authTime,priorAuth,subject,merchant,...row}])=>
    ({...row,id,...(payments && {transactionId:id})}));
  if(payments) ordered.sort((a,b)=>(b.at??-Infinity)-(a.at??-Infinity) || (a.id<b.id?1:-1));
  else ordered.reverse();
  const rows=ordered.slice(0,limit), last=rows.at(-1);
  if(access && last && (!job.minimal || job.subject)){
    const identities=await rt.ref('audit/access/identities').orderByKey().startAt(last.id).endAt(rows[0].id).get();
    // Historical identity records can contain fields no longer exported.
    for(const row of rows){
      const identity=identities.child(row.id).val();
      if(!identity) continue;
      const {userUid,userName,accessEmail}=identity;
      Object.assign(row,{userUid,userName,accessEmail});
    }
  }
  return {rows,next:ordered.length>limit?{key:last.id,at:last.at??null}:null};
}

function matches(row,job){
  if(job.report==='reads' && row.action!=='audit_read') return false;
  if(job.subject && ![row.uid,row.userUid,row.payerUid,row.actorUid,row.processedBy].includes(job.subject)) return false;
  if(!job.boothId) return true;
  const [,group,id]=/^([^/]+)\/([^/]+)/.exec(row.documentPath||'')||[];
  return (group==='reservation' && id===job.boothId) || row.documentPath==='info/booths/items/'+job.boothId ||
    Boolean(job.merchant && [row.boothUid,row.before?.boothUid,row.after?.boothUid].includes(job.merchant));
}

// One audit entry per request. A fresh ID token is required after the challenge.
// Pages use only the server's filters, snapshot cutoff and cursor.
async function checkCloudPermission(report,uid){
  if(report==='cloud' && !(await isRootUid(uid)))
    fail('절대 관리자만 클라우드 로그를 다운로드할 수 있습니다.','permission-denied');
}

export async function exportRecords(db,rt,{auth,data},actorName){
  const now=Date.now(), uid=auth.uid, authTime=auth.token?.auth_time;
  const root=rt.ref('audit/operations/entries');
  if(!Number.isSafeInteger(authTime)) fail('다시 로그인해 주세요.','unauthenticated');
  if(data.step==='begin'){
    const options=filters(data);
    await checkCloudPermission(options.report,uid);
    if(!burstAllowed('beginExport:'+uid,6))
      fail('조회 요청이 많습니다. 10초 후 다시 시작하세요.','resource-exhausted');
    const id=now+'-'+randomUUID();
    const entry=await withAuditDetails(db,{at:now,action:'audit_read',collection:'csv_'+options.report,
      actorUid:uid,actorName,...options,status:'challenge',priorAuth:authTime,count:0,seq:0});
    await root.child(id).set(entry);
    return {id};
  }
  if(typeof data.id!=='string'||!/^\d{13}-[a-f0-9-]{36}$/.test(data.id)) fail('다운로드를 다시 시작하세요.');
  const ref=root.child(data.id);
  const job=(await ref.get()).val();
  if(!job || job.actorUid!==uid || job.action!=='audit_read' || !job.collection?.startsWith('csv_'))
    fail('본인의 다운로드만 진행할 수 있습니다.','permission-denied');
  await checkCloudPermission(job.report,uid);
  if(!['challenge','loading','ready'].includes(job.status)) fail('이미 종료된 요청입니다.');
  async function save(patch){
    const result=await ref.transaction(current=>{
      const value=current||job;
      if(value.seq!==job.seq || value.status!==job.status) return;
      return {...value,...patch,seq:job.seq+1,updatedAt:Date.now()};
    });
    if(!result.committed) fail('이미 처리된 요청입니다.','aborted');
  }
  if(['cancelled','failed'].includes(data.step)){
    await save({status:data.step,cursor:null});
    return {ok:true};
  }
  if(now-job.at>1800000){
    await save({status:'expired',cursor:null});
    fail('다운로드 시간이 만료됐습니다. 다시 시작하세요.','failed-precondition');
  }
  if(job.status==='challenge'){
    if(data.step!=='page'||data.seq!==0||authTime<=job.priorAuth||authTime<Math.floor(job.at/1000)||
      now-job.at>300000 || authTime*1000>now+5000) fail('본인 인증 후 5분 안에 다시 시도하세요.','failed-precondition');
  } else if(job.authTime!==authTime) fail('로그인 상태가 변경됐습니다.','permission-denied');
  if(data.step==='download' && job.status==='ready'){
    await save({status:'download_requested',cursor:null,downloadAt:now});
    return {ok:true};
  }
  if(data.step!=='page'||job.status==='ready'||data.seq!==job.seq) fail('조회 순서를 확인하세요.');
  const init={};
  try{
    if(!job.seq){
      init.authTime=authTime;
      init.start=day(job.from);
      init.until=job.to ? Math.min(now,day(job.to)+86400000-1) : now;
      init.cutoff=now;
      if(job.studentId){
        init.subject=(await db.doc('users/_directory/studentIds/'+job.studentId).get()).get('uid');
        if(!init.subject) fail('등록된 학번을 찾을 수 없습니다.','not-found');
      }
      if(job.boothId){
        if(job.boothId==='council') init.merchant='reservation-system';
        else{
          const booth=await db.doc('info/booths/items/'+job.boothId).get();
          if(!booth.exists) fail('부스 ID를 확인하세요.','not-found');
          init.merchant=booth.get('merchantUid')||null;
        }
      }
    }
    const state={...job,...init};
    const list=sources(job.report), index=job.index||0, category=list[index];
    const page=category==='cloud'?await cloudPage(state,data.continuation):
      category==='ledger'?await ledgerPage(db,state):await logPage(rt,state,category);
    const filtered=page.rows.filter(r=>r.id!==data.id && matches(r,state));
    // Omit free text, object paths, change values and person identifiers before transmission.
    const rows=category==='cloud' ? filtered : state.minimal ? filtered.map(row=>Object.fromEntries(
      ['at','type','action','event','amount','cashAmount','subsidyAmount','boothUid','boothName','collection','channel','status','count',...(category==='access'?['accessRole','method']:[])]
        .filter(key=>row[key]!=null).map(key=>[key,row[key]]))) : filtered;
    const count=job.count+rows.length;
    const done=!page.next && index===list.length-1;
    let booths;
    if(!job.seq && category==='ledger'){
      booths=(await db.collection('info/booths/items').select('merchantUid','name').get()).docs
        .filter(d=>d.get('merchantUid')).map(d=>[d.get('merchantUid'),d.id,d.get('name')||'']);
      booths.push(['reservation-system','council','학생회 먹거리 부스']);
    }
    await save({...init,count,index:page.next?index:index+1,cursor:page.next,
      status:done?(count?'ready':'empty'):'loading'});
    return {rows,category,done,count,cutoff:state.cutoff,...(page.continuation && {continuation:page.continuation}),...(booths && {booths})};
  }catch(error){
    await save({status:'failed',cursor:null}).catch(()=>{});
    throw error;
  }
}

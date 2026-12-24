import {collectorRoles} from './bank-roles.js';
import {FieldValue,Timestamp} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';

const threshold=180_000, firstDeadline=300_000;
const heartbeatRef=(db,id)=>db.collection('bank/topup/collectorHealth').doc(id);
const stamp=()=>FieldValue.serverTimestamp();
const packages=d=>[...(d.get('allowedPackages')||[])].sort();

export async function heartbeat(db,request,authorize,verify) {
  const {deviceId,at,signature,applied,lastNotificationAt}=request.data.heartbeat || {};
  const uid=request.auth.uid;
  if(typeof deviceId!=='string' || !/^[\w.-]{1,160}$/.test(deviceId) || /^\.{1,2}$/.test(deviceId) ||
    (applied!==undefined && (typeof applied!=='string' || applied.length>5200)) ||
    !Number.isSafeInteger(at) || Math.abs(Date.now()-at)>90000 || typeof signature!=='string')
    throw new HttpsError('invalid-argument','기기와 시간을 확인하세요.');
  if(lastNotificationAt!==undefined && (applied===undefined || !Number.isSafeInteger(lastNotificationAt) ||
      lastNotificationAt<0 || lastNotificationAt>at))
    throw new HttpsError('invalid-argument','마지막 알림 시각을 확인하세요.');
  const message=lastNotificationAt!==undefined ? ['heartbeat-v3',deviceId,uid,at,applied,lastNotificationAt] :
    applied===undefined?['heartbeat',deviceId,uid,at]:['heartbeat-v2',deviceId,uid,at,applied];
  const deviceRef=db.collection('bank/topup/collectorDevices').doc(deviceId);
  const healthRef=heartbeatRef(db,deviceId);
  const signedByOwner=device=>device.exists && device.get('uid')===uid &&
    verify(device.get('publicKeySpki'),message.join('|'),signature);
  return db.runTransaction(async tx=>{
    await authorize(request,collectorRoles,tx);
    const [device,health]=await tx.getAll(deviceRef,healthRef);
    if(device.get('status')!=='active' || device.get('uid')!==uid)
      throw new HttpsError('permission-denied','등록된 기기를 확인하세요.',{reason:'device_ineligible'});
    if(!signedByOwner(device))
      throw new HttpsError('permission-denied','등록된 기기를 확인하세요.',{reason:'signature_invalid'});
    if((health.get('signedAt')||0)>=at) throw new HttpsError('failed-precondition','이미 처리된 신호입니다.');
    const allowedPackages=packages(device);
    if(health.get('offline')) warn(tx,db,{state:'online',deviceId});
    // This device time is display-only. Payment deadlines use the deposit record.
    const previous=health.get('uid')===uid ? health.get('lastNotificationAt')?.toMillis()||0 : 0;
    const latest=Math.max(previous,lastNotificationAt||0);
    tx.set(health.ref,{uid,signedAt:at,lastHeartbeatAt:stamp(),offline:false,
      lastRejectedAt:FieldValue.delete(),lastRejectReason:FieldValue.delete(),rejectCount:FieldValue.delete(),
      reportsNotificationTime:lastNotificationAt!==undefined,
      lastNotificationAt:latest ? Timestamp.fromMillis(latest) : null,
      applied:applied??null,unsyncedSince:applied!=null && (!allowedPackages.length || applied!==allowedPackages.join(',')) ? (health.get('unsyncedSince') || stamp()) : null},{merge:true});
    return {connected:true,allowedPackages};
  }).catch(async error=>{
    const reason=error.details?.reason;
    if(error.code==='permission-denied' && ['passkey_session_invalid','account_ineligible','device_ineligible'].includes(reason)){
      // The failed transaction rolled back. Recheck ownership and signature under a fresh lock.
      try {
        await db.runTransaction(async tx=>{
          const [device,health]=await tx.getAll(deviceRef,healthRef);
          if(!signedByOwner(device) || (health.get('signedAt')||0)>=at) return;
          tx.set(healthRef,{lastRejectedAt:stamp(),lastRejectReason:reason,rejectCount:FieldValue.increment(1)},{merge:true});
        });
      } catch { /* Diagnostic writes must never replace the original denial. */ }
    }
    throw error;
  });
}

// Pre-v3 apps do not include receipt times in their heartbeat. Update their
// display after the ledger commit, never in the transaction that credits points.
export async function legacyNotification(db,deviceId,receivedAt) {
  const ref=heartbeatRef(db,deviceId);
  await db.runTransaction(async tx=>{
    const health=await tx.get(ref);
    if(!health.exists || health.get('reportsNotificationTime') ||
        (health.get('lastNotificationAt')?.toMillis()||0)>=receivedAt) return;
    tx.update(ref,{lastNotificationAt:Timestamp.fromMillis(receivedAt)});
  });
}

function warn(tx,db,data) {
  tx.create(db.collection('bank/topup/collectorWarnings').doc(),{...data,createdAt:stamp()});
}

function describe(device,h,now) {
  const assigned=h.get('uid')===device.get('uid');
  const last=assigned && h.get('lastHeartbeatAt')?.toMillis();
  const started=device.get('updatedAt') || device.get('createdAt') || h.get('monitorSince');
  const active=device.get('status')==='active', banks=packages(device);
  const status=!active?'inactive':last ? (now-last>=threshold?'offline':'online') :
    started && now-started.toMillis()>=firstDeadline?'offline':'waiting';
  const applied=assigned?h.get('applied'):null;
  const sync=applied==null?'unknown':banks.length && banks.join(',')===applied?'synced':'pending';
  return {id:device.id,email:device.get('email')||'',packages:banks,status,sync,
    lastRejectedAt:h.get('lastRejectedAt')?.toMillis()||null,lastRejectReason:h.get('lastRejectReason')||null,
    rejectCount:h.get('rejectCount')||0,
    lastHeartbeatAt:last || null,lastNotificationAt:assigned ? h.get('lastNotificationAt')?.toMillis() || null : null};
}

async function readDevices(db,tx) {
  const query=db.collection('bank/topup/collectorDevices').select('status','email','uid','allowedPackages','updatedAt','createdAt');
  const devices=tx?await tx.get(query):await query.get();
  const signals=devices.empty ? [] : await (tx||db).getAll(...devices.docs.map(d=>heartbeatRef(db,d.id)));
  const now=Date.now();
  return devices.docs.map((device,i)=>({device,signal:signals[i],view:describe(device,signals[i],now)}));
}

export async function deviceStatus(db) {
  return (await readDevices(db)).map(row=>row.view);
}

// The health stop is independent of all operator switches. Recovery never reopens payment automatically.
export async function checkCollectorHealth(db) {
  await db.runTransaction(async tx=>{
    const rows=await readDevices(db,tx);
    const site=await tx.get(db.doc('info/site'));
    const active=rows.filter(({view})=>view.status!=='inactive');
    for(const {device,signal,view} of active) {
      if(!device.get('updatedAt') && !device.get('createdAt') && !signal.get('monitorSince'))
        tx.set(signal.ref,{monitorSince:stamp()},{merge:true});
      if(view.status!=='offline' || signal.get('offline')) continue;
      tx.set(signal.ref,{offline:true},{merge:true});
      warn(tx,db,{state:'offline',deviceId:device.id,first:!view.lastHeartbeatAt});
    }
    if(!site.exists) return;
    const usable=active.some(({view:v})=>v.status==='online' && v.sync!=='pending' && v.packages.length);
    const allDown=active.length ? active.every(({view:v,signal})=>v.status==='offline' ||
      (v.status==='online' && (!v.packages.length || (v.sync==='pending' && Date.now()-signal.get('unsyncedSince')?.toMillis()>=threshold)))) : !!rows.length || site.get('collectorMonitored')===true;
    const patch={};
    if(active.length && !site.get('collectorMonitored')) patch.collectorMonitored=true;
    const paused=site.get('collectorPaused')===true;
    if(allDown && !paused) Object.assign(patch,{collectorPaused:true,collectorRecovered:false});
    if(paused && usable!==!!site.get('collectorRecovered')) patch.collectorRecovered=usable;
    const enabled=site.get('festivalEnded')!==true && site.get('systemOpen')!==false && site.get('topupEnabled')!==false &&
      site.get('autoTopupEnabled')===true && site.get('newTopupsEnabled')!==false;
    if(enabled && (paused || allDown)) {
      const incident=site.get('collectorIncident') || db.collection('bank/topup/collectorWarnings').doc().id;
      if(!site.get('collectorIncident')) patch.collectorIncident=incident;
      if(!usable && !site.get('collectorStopNotified')) {
        warn(tx,db,{state:'stopped',pool:true,incident});
        patch.collectorStopNotified=true;
      }
      if(usable && !site.get('collectorRecoveryNotified')) {
        warn(tx,db,{state:'recovered',pool:true,incident});
        patch.collectorRecoveryNotified=true;
      }
    }
    if(Object.keys(patch).length) tx.set(site.ref,patch,{merge:true});
  });
}

export async function resumeCollectors(db,request,authorize) {
  await db.runTransaction(async tx=>{
    await authorize(request,['admin1'],tx);
    const rows=await readDevices(db,tx);
    if(!rows.some(({view:v})=>v.status==='online' && v.sync!=='pending' && v.packages.length))
      throw new HttpsError('failed-precondition','연결된 수집기의 은행 앱 설정을 확인하세요.');
    tx.update(db.doc('info/site'),{collectorPaused:false,collectorRecovered:false,
      collectorIncident:FieldValue.delete(),collectorStopNotified:FieldValue.delete(),collectorRecoveryNotified:FieldValue.delete(),
      updatedBy:request.auth.uid,updatedAt:stamp()});
  });
  return {ok:true};
}

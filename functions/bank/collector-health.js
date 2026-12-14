import {FieldValue} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';

const threshold=180_000;
const heartbeatRef=(db,id)=>db.collection('bank/topup/collectorHealth').doc(id);
const warning=(db,id,state,at)=>db.collection('bank/topup/collectorWarnings').doc(id+'-'+state+'-'+at);
const stamp=()=>FieldValue.serverTimestamp();

export async function heartbeat(db,request,authorize,verify) {
  const {deviceId,at,signature}=request.data.heartbeat || {};
  const uid=request.auth.uid;
  if(typeof deviceId!=='string' || !/^[\w.-]{1,160}$/.test(deviceId) || /^\.{1,2}$/.test(deviceId) ||
    !Number.isSafeInteger(at) || Math.abs(Date.now()-at)>90000 || typeof signature!=='string')
    throw new HttpsError('invalid-argument','기기와 시간을 확인하세요.');
  return db.runTransaction(async tx=>{
    await authorize(request,['admin1','deposit_checker'],tx);
    const [device,health]=await tx.getAll(db.collection('bank/topup/collectorDevices').doc(deviceId),heartbeatRef(db,deviceId));
    if(device.get('status')!=='active' || device.get('uid')!==uid ||
        !verify(device.get('publicKeySpki'),['heartbeat',deviceId,uid,at].join('|'),signature))
      throw new HttpsError('permission-denied','등록된 기기를 확인하세요.');
    if((health.get('signedAt')||0)>=at) throw new HttpsError('failed-precondition','이미 처리된 신호입니다.');
    if(health.get('offline')) tx.create(warning(db,deviceId,'online',at),{state:'online',deviceId,createdAt:stamp()});
    tx.set(health.ref,{uid,signedAt:at,lastHeartbeatAt:stamp(),offline:false},{merge:true});
    return {connected:true};
  });
}

export async function checkCollectorHealth(db) {
  const stale=await db.collection('bank/topup/collectorHealth').where('lastHeartbeatAt','<=',new Date(Date.now()-threshold)).get();
  await Promise.all(stale.docs.filter(doc=>!doc.get('offline')).map(doc=>db.runTransaction(async tx=>{
    const [device,current]=await tx.getAll(db.collection('bank/topup/collectorDevices').doc(doc.id),doc.ref);
    const last=current.get('lastHeartbeatAt')?.toMillis();
    if(!last || current.get('offline') || Date.now()-last<threshold ||
      device.get('status')!=='active' || device.get('uid')!==current.get('uid')) return;
    tx.update(doc.ref,{offline:true});
    tx.create(warning(db,doc.id,'offline',last),{state:'offline',deviceId:doc.id,createdAt:stamp()});
  })));
}

export async function deviceStatus(db) {
  const devices=await db.collection('bank/topup/collectorDevices').select('status','email','uid','allowedPackages').get();
  const signals=devices.empty ? [] : await db.getAll(...devices.docs.map(d=>heartbeatRef(db,d.id)));
  return devices.docs.map((d,i)=>{
    const h=signals[i],last=h.get('uid')===d.get('uid') ? h.get('lastHeartbeatAt')?.toMillis() : null;
    const active=d.get('status')==='active';
    return {id:d.id,email:d.get('email')||'',packages:d.get('allowedPackages')||[],
      status:!active?'inactive':!last?'waiting':Date.now()-last>=threshold?'offline':'online',
      lastHeartbeatAt:last || null,lastNotificationAt:h.get('lastNotificationAt')?.toMillis() || null};
  });
}

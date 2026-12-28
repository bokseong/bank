import {inbox,remember} from './inbox.js';
import { readProfile, readProfiles } from './profile-path.js';
import { createHash, randomUUID } from 'node:crypto';
import webpush from 'web-push';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { onCall } from './verified-call.js';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { activeLine, ownWaits, classStates, councilStates } from './booth-wait.js';
import { alertThresholds, dueTimes, extraTimes, preference } from './wait-policy.js';
import { normalizeRole, paymentRoles, hasBoothSession, councilCatalogBooths } from './bank-roles.js';

const region = 'asia-northeast3';
const digest = value => createHash('sha256').update(value).digest('hex');
const queueDb = () => getFirestore();
async function keys() {
  const db = getFirestore(), ref = db.doc('info/internal/privateConfig/waitPush');
  return db.runTransaction(async tx=>{
    const existing = await tx.get(ref);
    if (existing.exists) return existing.data();
    const pair = webpush.generateVAPIDKeys();
    tx.create(ref,pair);
    return pair;
  });
}
function subscriptionData(value) {
  let url;
  try { url = new URL(value.endpoint); } catch { /* invalid */ }
  const host = url?.hostname;
  const allowed = host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
    host === 'web.push.apple.com' || host?.endsWith('.push.apple.com') ||
    host?.endsWith('.notify.windows.com');
  if (!allowed || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.href.length > 4096 || !/^[\w-]{87}$/.test(value?.keys?.p256dh) || !/^[\w-]{22}$/.test(value?.keys?.auth)) {
    throw new HttpsError('invalid-argument','이 기기의 푸시 구독을 확인할 수 없습니다.');
  }
  return {endpoint:url.href, keys:{p256dh:value.keys.p256dh,auth:value.keys.auth}};
}
function checkPersonalMode(user,auth) {
  if (user?.status !== 'active' || user.withdrawalId || !paymentRoles.includes(normalizeRole(user.role)) || hasBoothSession(user,auth)) {
    throw new HttpsError('permission-denied','개인 모드에서만 알림을 설정할 수 있습니다.');
  }
}
export const waitAlertSettings = onCall({region,enforceAppCheck:true},async request=>{
  const uid=request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated','로그인하세요.');
  if(request.data?.action==='clock') return {serverNow:Date.now()};
  const db=getFirestore(), user=(await readProfile(db, uid)).data();
  if (request.data?.uid !== undefined && request.data.uid !== uid) throw new HttpsError('failed-precondition','로그인 계정이 변경되었습니다.');
  const ref=db.collection('reservation/_alerts/waitAlertSettings').doc(uid), data=request.data || {};
  if (data.action==='inbox' && user?.status==='active' && !user.withdrawalId && !user.systemMerchant) {
    if(data.clear!==undefined && (data.uid!==uid || data.read!==undefined || !Array.isArray(data.clear) ||
        !data.clear.length || data.clear.length>40 || data.clear.some(id=>typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id))))
      throw new HttpsError('invalid-argument','삭제할 알림을 확인하세요.');
    return inbox(db,uid,data.read,data.clear);
  }
  checkPersonalMode(user,request.auth);
  if (data.action==='read') return {settings:{enabled:true,...(await ref.get()).data()}, publicKey:(await keys()).publicKey};
  if (data.action==='connect') {
    if (data.uid !== uid) throw new HttpsError('failed-precondition','로그인 계정이 변경되었습니다.');
    const sub=subscriptionData(data.subscription);
    const device=db.collection('reservation/_alerts/waitPushDevices').doc(digest(sub.endpoint));
    return db.runTransaction(async tx=>{
      const [profile,settings,registered]=await readProfiles(db,[uid],tx,ref,device);
      checkPersonalMode(profile.data(),request.auth);
      if (settings.get('enabled')===false) return {connected:false};
      if (!settings.exists) tx.create(ref,{enabled:true,extra:[],booths:{}});
      if (registered.get('uid')!==uid || registered.get('subscription.keys.auth')!==sub.keys.auth ||
          registered.get('subscription.keys.p256dh')!==sub.keys.p256dh) tx.set(device,{uid,subscription:sub});
      return {connected:true};
    });
  }
  if (data.action!=='save') throw new HttpsError('invalid-argument','잘못된 작업입니다.');
  const boothId=data.boothId;
  if (boothId && (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(boothId) || ['constructor','prototype','__proto__'].includes(boothId))) throw new HttpsError('invalid-argument','잘못된 부스입니다.');
  if (boothId && !(await ownWaits(db,getFirestore(),uid)).some(r=>r.boothId===boothId)) throw new HttpsError('failed-precondition','현재 대기 중인 부스만 설정할 수 있습니다.');
  let extra;
  try { extra=extraTimes(data.extra); } catch(e) {throw new HttpsError('invalid-argument',e.message);}
  if (typeof data.enabled !== 'boolean') throw new HttpsError('invalid-argument','알림 상태를 선택하세요.');
  const sub=data.subscription ? subscriptionData(data.subscription) : null;
  if (boothId && data.enabled && !sub && !data.inherit) throw new HttpsError('failed-precondition','이 기기의 알림을 먼저 허용하세요.');
  return db.runTransaction(async tx=>{
    const [profile,existing] = await readProfiles(db, [uid], tx, ref);
    checkPersonalMode(profile.data(),request.auth);
    const current=existing.data() || {};
    const settings={enabled:current.enabled ?? true,extra:current.extra || [],booths:{...current.booths}};
    if (boothId) {
      if (data.inherit) delete settings.booths[boothId];
      else settings.booths[boothId]={enabled:data.enabled,extra};
    } else {
      if (settings.enabled!==data.enabled || !data.enabled) {
        for (const entry of Object.values(settings.booths)) delete entry.enabled;
      }
      settings.enabled=data.enabled;settings.extra=extra;
    }
    if (sub) tx.set(db.collection('reservation/_alerts/waitPushDevices').doc(digest(sub.endpoint)),{uid,subscription:sub});
    tx.set(ref,settings);
    return {settings};
  });
});

async function boothAlert(boothId) {
  const path = boothId === 'council' ? 'reservation/council/settings/onsiteQr' : 'info/booths/items/'+boothId;
  return (await getFirestore().doc(path).get()).get('alertAhead');
}
async function evaluate(row, observed, alertAhead) {
  if (!row.uid || row.status === 'held') return;
  const db=getFirestore(), ref=db.collection('reservation/_alerts/waitAlertProgress').doc(digest(JSON.stringify([row.boothId,row.id])));
  await db.runTransaction(async tx=>{
    const stateDoc=await tx.get(ref);
    const state=stateDoc.data() || {};
    if (state.observed > observed) return;
    const due=dueTimes(row.ahead,state.ahead,state.sent || [],alertAhead);
    if (!due.length && state.ahead === row.ahead) return;
    tx.set(ref,{observed,ahead:row.ahead,sent:[...(state.sent || []),...due]});
    if (due.length) {
      const delivery=ref.collection('waitDeliveries').doc(String(Math.min(...due)));
      tx.create(delivery,{uid:row.uid,boothId:row.boothId,rowId:row.id,ahead:row.ahead,threshold:Math.min(...due)});
    }
  });
}
async function queueChanged(event,boothId) {
  const prev=event.data.before.data(),next=event.data.after.data();
  // Publish only invalidation timestamps. Queue contents still require a role-checked call.
  if(!prev || !next || ['status','currentStatus','queueOrder','number','menu','menuName','uid','customerUid']
      .some(key=>prev[key]!==next[key])){
    const db=getFirestore(), signals=db.batch();
    const stamp={updatedAt:FieldValue.serverTimestamp()};
    signals.set(db.doc('reservation/'+boothId+'/signals/queue'),stamp);
    for(const uid of new Set([prev?.uid,prev?.customerUid,next?.uid,next?.customerUid])){
      if(uid && !uid.includes('/'))signals.set(db.collection('reservation/_alerts/customerSignals').doc(uid),stamp);
    }
    await signals.commit();
  }
  if(boothId==='council' && next?.customerUid && next.currentStatus==='called' && prev?.currentStatus!=='called')
    await notifyPersonal(getFirestore(),event.data.after.ref,next.customerUid,'called',
      '학생회 먹거리 부스','부스에서 호출했습니다. 수령하러 와 주세요.','reservations.html',{boothId});
  if (boothId !== 'council' && next?.uid && next.status !== prev?.status &&
      ['preparing','ready','picked_up'].includes(next.status)) {
    const db = getFirestore();
    const ticket = digest(JSON.stringify([boothId,event.params.id]));
    const delivery = db.doc(`reservation/_alerts/waitAlertProgress/${ticket}/waitDeliveries/status-${next.status}`);
    await db.runTransaction(async tx => {
      if (!(await tx.get(delivery)).exists) {
        tx.create(delivery,{uid:next.uid,boothId,rowId:event.params.id,status:next.status});
      }
    });
  }
  const orderKey=boothId==='council'?'queueOrder':'number';
  const statusKey=boothId==='council'?'currentStatus':'status';
  const active = boothId === 'council' ? councilStates.filter(state=>state!=='held') : classStates;
  if (prev && next && prev[orderKey]===next[orderKey] &&
      active.includes(prev[statusKey])===active.includes(next[statusKey])) return;
  const rows=await activeLine(queueDb(boothId),boothId);
  const appended = boothId !== 'council' && !prev && next;
  const affected = appended ? rows.filter(r=>r.id===event.params.id) : rows;
  if (!affected.length) return;
  const alertAhead = await boothAlert(boothId);
  for(let i=0;i<affected.length;i+=25) await Promise.all(affected.slice(i,i+25).map(r=>evaluate(r,r.observed,alertAhead)));
}
export const classWaitChanged=onDocumentWritten({region,retry:true,document:'reservation/{boothId}/tickets/{id}'},e=>e.params.boothId==='council' ? null : queueChanged(e,e.params.boothId));
export const councilWaitChanged=onDocumentWritten({region,retry:true,document:'reservation/council/tickets/{id}'},e=>queueChanged(e,'council'));
export const waitPreferencesChanged=onDocumentWritten({region,retry:true,document:'reservation/_alerts/waitAlertSettings/{uid}'},async e=>{
  const rows=await ownWaits(getFirestore(),getFirestore(),e.params.uid);
  await Promise.all(rows.map(async row=>evaluate(row,row.observed,await boothAlert(row.boothId))));
});
export const sendWaitPush=onDocumentCreated({region,retry:true,document:'reservation/_alerts/waitAlertProgress/{ticket}/waitDeliveries/{id}'},async e=>{
  const ref=e.data.ref, job=e.data.data(), db=getFirestore();
  const [settings,user,devices,source] = await Promise.all([
    db.doc('reservation/_alerts/waitAlertSettings/'+job.uid).get(),readProfile(db, job.uid),
    db.collection('reservation/_alerts/waitPushDevices').where('uid','==',job.uid).get(),
    job.status ? db.doc(`reservation/${job.boothId}/tickets/${job.rowId}`).get() : activeLine(queueDb(job.boothId),job.boothId)
  ]);
  const pref=preference(settings.data() || {},job.boothId);
  if (user.get('status')!=='active' || !paymentRoles.includes(normalizeRole(user.get('role')))) return;
  let message;
  if (job.status) {
    const reservation = source.data();
    if (reservation?.uid !== job.uid || reservation.status !== job.status) return;
    message = {booth:reservation.boothName,status:job.status,number:reservation.reservationNo || reservation.number};
  } else {
    const row=source.find(r=>r.id===job.rowId && r.uid===job.uid);
    if (!row || row.ahead !== job.ahead || !alertThresholds(await boothAlert(job.boothId)).includes(job.threshold)) return;
    message = {booth:row.booth,ahead:row.ahead};
  }
  const text=job.status ? {preparing:'예약 준비 중입니다.',ready:'준비가 완료되었습니다. 부스에서 수령해 주세요.',picked_up:'수령이 완료되었습니다.'}[job.status]
    : message.ahead===0?'내 차례입니다.':'앞에 '+message.ahead+'팀이 남았습니다.';
  await remember(db,job.uid,ref.path,message.booth || '부스 예약',text,'reservations.html');
  if (!settings.exists || !pref.enabled || devices.empty) return;
  await sendToDevices(db,ref,devices,job.uid,message,'wait-'+e.params.ticket+'-'+e.params.id);
});

// The withdrawal transaction writes one notice, without a name or user ID.
// The inbox key and per-device receipts stay stable across trigger retries.
export const notifyBoothDeparture=onDocumentCreated({
  region,retry:true,document:'reservation/_alerts/boothDepartures/{id}'
},async event=>{
  const db=getFirestore(), notice=event.data;
  const booths=notice.get('booths') || [];
  const body=booths.length
    ? booths.map(b=>b.name+' · '+(b.remaining ? '남은 대표 '+b.remaining+'명' : '대표 재배정 필요')).join(' / ')
    : '담당 부스가 없는 부스 대표가 탈퇴했습니다.';
  await notifyOperations(db,notice,'departure','부스 대표 탈퇴',body,'admin.html#booths');
});

export async function notifyOperations(db,notice,kind,title,body,link) {
  const admins=await db.collection('users').where('role','in',['admin1','admin']).get();
  for (const admin of admins.docs) {
    if (admin.get('status')!=='active' || admin.get('systemMerchant')) continue;
    const uid=admin.get('uid') || admin.id;
    const item=await remember(db,uid,notice.ref.path+'/'+kind,title,body,link);
    if (!item) continue;
    const settings=await db.doc('reservation/_alerts/waitAlertSettings/'+uid).get();
    if (!settings.exists || settings.get('enabled')===false) continue;
    const devices=await db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get();
    if (!devices.empty) await sendToDevices(db,notice.ref,devices,uid,{operations:true,boothDeparture:kind==='departure',kind,body,...(kind==='banner'&&{page:link})},kind+'-'+notice.id);
  }
}

export const notifyBoothRefund=onDocumentCreated({region,retry:true,document:'bank/ledger/cancellationRequests/{id}'},async event=>{
  const request=event.data;
  const boothId=request.get('boothId');
  if (!boothId || (await request.ref.get()).get('status')!=='awaiting_consent') return;
  const db=getFirestore();
  const booth=await db.doc('info/booths/items/'+boothId).get();
  const link='booth-management.html?booth='+encodeURIComponent(boothId)+'#refunds';
  const name=boothId==='council'?'학생회 먹거리 부스':booth.get('name') || '부스 관리';
  let sent=false;
  for (const uid of ['council','council-donate'].includes(boothId)?[]:booth.get('managerUids') || []) {
    const user=await readProfile(db,uid);
    if (user.get('status')!=='active' || user.get('withdrawalId') ||
        normalizeRole(user.get('role'))!=='booth_rep' || uid===request.get('payerUid')) continue;
    sent=true;
    await notifyPersonal(db,request.ref,uid,'refund-request',name,'새 환불 요청이 있습니다.',link,{boothId,refund:true});
  }
  if(!sent) {
    const roles=boothId==='council' || councilCatalogBooths.includes(boothId) ? ['admin1','admin','support','council','admin2','admin3','field_admin'] : ['admin1','admin'];
    const admins=await db.collection('users').where('role','in',roles).get();
    for(const admin of admins.docs) {
      const uid=admin.get('uid') || admin.id;
      if(uid!==request.get('payerUid') && admin.get('status')==='active')
        await notifyPersonal(db,request.ref,uid,'refund-request',name,'새 환불 요청이 있습니다.',link,{boothId,refund:true,adminOnly:true});
    }
  }
});

export const notifyRefundDeclined=onDocumentWritten({region,retry:true,document:'bank/ledger/cancellationRequests/{id}'},async event=>{
  const {before,after}=event.data;
  if(after.get('status')!=='declined' || before.get('status')==='declined' ||
     (await after.ref.get()).get('status')!=='declined') return;
  const title=after.get('kind')==='cancellation'?'결제 취소 거절':'환불 거절';
  await notifyPersonal(getFirestore(),after.ref,after.get('payerUid'),'declined',title,
    '요청이 거절되었습니다. 거래 내역을 확인해 주세요.','history.html');
});

export async function notifyPersonal(db,ref,uid,kind,title,body,page,options={}) {
  const item=await remember(db,uid,ref.path+'/'+kind,title,body,page);
  if(!item) return;
  const devices=await db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get();
  if(devices.empty) return;
  // Keep transaction amounts out of the lock screen.
  const {pushBody,...flags}=options;
  await sendToDevices(db,ref,devices,uid,{...flags,personal:true,title,page,
    body:kind==='ledger'?'거래 내역에서 확인하세요.':(pushBody||body)},'notice-'+item.id.slice(0,32));
}

export async function notifyTopupExpiry(db,ref) {
  const order=await ref.get();
  if(order.get('expiryNotice')!=='pending') return;
  const uid=order.get('uid');
  if(uid && order.get('status')==='expired') await remember(db,uid,ref.path+'/expired',
    '입금 기한 만료','이전 금액으로 송금하지 마세요. 이미 보냈다면 운영 본부에 문의하세요.','topup.html');
  let outcome='skipped';
  if(uid && order.get('status')==='expired' && Date.now()-order.get('expiresAt').toMillis()<5*60000) {
    const [user,prefs,devices]=await Promise.all([readProfile(db,uid),
      db.doc('reservation/_alerts/waitAlertSettings/'+uid).get(),
      db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get()]);
    if(user.get('status')==='active' && !user.get('withdrawalId') && prefs.exists && prefs.get('enabled')!==false && !devices.empty) {
      await sendToDevices(db,ref,devices,uid,{topupExpired:true,deadline:order.get('expiresAt').toMillis()},'topup-'+digest(ref.id).slice(0,24));
      outcome='processed';
    }
  }
  await db.runTransaction(async tx=>{
    const latest=await tx.get(ref);
    if(latest.get('expiryNotice')==='pending') tx.update(ref,{expiryNotice:outcome});
  });
}

export async function topupNotice(db,ref,kind,until=0) {
  const snap=await ref.get(),uid=snap.get('uid');
  const offer=kind==='offer';
  if(!uid || snap.get('status')!==(offer?'waiting':'pending')) return;
  if(until && (snap.get('expiresAt')?.toMillis()!==until || until<=Date.now())) return;
  if(kind==='warning' && snap.get('collectorReviewId')) return;
  const [title,body]={
    offer:['충전 차례 안내','충전 화면에서 남은 시간 안에 배정을 확인해 주세요.'],
    assigned:['입금 금액 배정','충전 화면에서 송금할 금액과 남은 시간을 확인하세요.'],
    warning:['입금 마감 임박','입금 기한이 30초 이내에 끝납니다. 이미 보냈다면 다시 송금하지 마세요.'],
    review:['입금 확인 중','운영 본부에서 확인 중입니다. 다시 송금하지 마세요.']
  }[kind];
  const item=await remember(db,uid,ref.path+'/'+kind+'/'+until,title,body,'topup.html',until);
  if(!item) return;
  const prefs=await db.doc('reservation/_alerts/waitAlertSettings/'+uid).get();
  if(!prefs.exists || prefs.get('enabled')===false) return;
  const devices=await db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get();
  if(!devices.empty) await sendToDevices(db,ref,devices,uid,{topupNotice:true,review:kind==='review',title,body,deadline:until},'charge-'+item.id.slice(0,24));
}

const maxAttempts = 3;
function pushFailure(error) {
  const code = Number(error?.statusCode);
  const status = Number.isInteger(code) && code >= 100 && code <= 599 ? code : 0;
  const expired = status === 404 || status === 410;
  const transient = !status || status >= 500 || [408,425,429].includes(status);
  return {status,expired,transient};
}

async function sendToDevices(db,ref,devices,uid,message,tag) {
  const pair=await keys();
  async function deliver(device) {
    const done=ref.collection('devices').doc(message.personal || message.topupNotice || message.operations ? tag+'-'+device.id : device.id);
    const owner=randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const [receipt,latest] = await tx.getAll(done,device.ref);
      if (latest.get('uid') !== uid || !latest.updateTime?.isEqual(device.updateTime)) return false;
      if(message.personal) {
        const user=await readProfile(db,uid,tx);
        const prefs=await tx.get(db.doc('reservation/_alerts/waitAlertSettings/'+uid));
        if(user.get('status')!=='active' || user.get('withdrawalId') || !prefs.exists ||
           !preference(prefs.data(),message.boothId).enabled) return false;
        if(message.refund) {
          if((await tx.get(ref)).get('status')!=='awaiting_consent') return false;
          if(message.adminOnly) {
            const role=normalizeRole(user.get('role'));
            if(role!=='admin1' && !(['support','council'].includes(role) && (message.boothId==='council' || councilCatalogBooths.includes(message.boothId)))) return false;
          } else if(message.boothId==='council-donate' || normalizeRole(user.get('role'))!=='booth_rep' ||
              !(await tx.get(db.doc('info/booths/items/'+message.boothId))).get('managerUids')?.includes(uid)) return false;
        }
      }
      if(message.operations) {
        const admin=await readProfile(db,uid,tx);
        const prefs=await tx.get(db.doc('reservation/_alerts/waitAlertSettings/'+uid));
        if(admin.get('status')!=='active' || normalizeRole(admin.get('role'))!=='admin1' ||
           admin.get('withdrawalId') || !prefs.exists || prefs.get('enabled')===false) return false;
      }
      if(message.topupNotice) {
        const [order,settings]=await tx.getAll(ref,db.doc('reservation/_alerts/waitAlertSettings/'+uid));
        if(order.get('uid')!==uid || !['waiting','pending'].includes(order.get('status')) ||
            (message.review ? !order.get('collectorReviewId') :
              order.get('collectorReviewId') || order.get('expiresAt')?.toMillis()!==message.deadline || Date.now()>=message.deadline) ||
            !settings.exists || settings.get('enabled')===false) return false;
      }
      if(message.topupExpired) {
        const [order,settings]=await tx.getAll(ref,db.doc('reservation/_alerts/waitAlertSettings/'+uid));
        if(order.get('uid')!==uid || order.get('status')!=='expired' || !settings.exists || settings.get('enabled')===false) return false;
      }
      const previous = receipt.data();
      if (['processed','failed'].includes(previous?.state)) return false;
      if (previous?.state === 'sending' && previous.at?.toMillis() + 30000 > Date.now()) {
        throw new Error('Push delivery is still leased');
      }
      const attempts=(previous?.attempts || 0)+1;
      if (attempts > maxAttempts) {
        tx.update(done,{state:'failed',at:FieldValue.serverTimestamp()});
        return false;
      }
      tx.set(done,{state:'sending',owner,attempts,at:FieldValue.serverTimestamp()});
      return attempts;
    });
    if (!claimed) return;
    const payload=JSON.stringify({uid,...message,tag});
    try {
      await webpush.sendNotification(device.get('subscription'),payload,{TTL:120,timeout:10000,
        topic:digest(tag).slice(0,32),urgency:'high',vapidDetails:{subject:'https://bokseong.github.io/bank/',...pair}});
    } catch(err) {
      const {status,expired,transient}=pushFailure(err);
      const retry=transient && claimed < maxAttempts;
      const recorded=await db.runTransaction(async tx=>{
        if ((await tx.get(done)).get('owner')!==owner) return false;
        if (expired) {
          const latest=await tx.get(device.ref);
          if (latest.get('uid')===uid && latest.updateTime?.isEqual(device.updateTime)) tx.delete(device.ref);
        }
        tx.update(done,{state:retry?'retry':'failed',status,at:FieldValue.serverTimestamp()});
        return true;
      });
      if (!recorded) return;
      // Never log subscription URLs, provider response bodies or account identifiers.
      console.warn('push_delivery_failed',{status,attempt:claimed,retry});
      if (retry) throw new Error('Temporary push failure ('+status+')');
      return;
    }
    await db.runTransaction(async tx=>{
      if ((await tx.get(done)).get('owner')===owner) tx.update(done,{state:'processed',at:FieldValue.serverTimestamp()});
    });
  }
  const results=await Promise.allSettled(devices.docs.map(deliver));
  const failed=results.find(result=>result.status==='rejected');
  if (failed) throw failed.reason;
}

// Admin notices contain no names, amounts or transaction IDs.
export async function alertAdministrators(db,tag,previous,service=false,notice=null) {
  const title=service?'서버 상태 점검 필요':'거래 점검 알림';
  const body=service?'최근 서버 오류 또는 응답 지연이 늘었습니다. 관리자 화면에서 확인하세요.':'관리자 화면에서 거래 점검 항목을 확인하세요.';
  const admins=await db.collection('users').where('role','in',['admin1','admin']).get();
  const delivered=new Set(previous);
  const deliveries=await Promise.allSettled(admins.docs.map(async user=>{
    const uid=user.get('uid') || user.id;
    if (user.get('status')!=='active' || user.get('systemMerchant')) return;
    if (!await remember(db,uid,tag,notice?.title||title,notice?.body||body,notice?.page||'admin.html#recovery')) return;
    const settings=await db.doc('reservation/_alerts/waitAlertSettings/'+uid).get();
    if (!settings.exists || settings.get('enabled')===false) return;
    const devices=await db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get();
    if (devices.empty) return;
    const pair=await keys();
    const results=await Promise.allSettled(devices.docs.map(async device=>{
      if (delivered.has(device.id)) return;
      const [fresh,owner,preference]=await db.getAll(user.ref,device.ref,settings.ref);
      if ((fresh.get('uid') || fresh.id)!==uid || fresh.get('status')!=='active' || normalizeRole(fresh.get('role'))!=='admin1' ||
          owner.get('uid')!==uid || !preference.exists || preference.get('enabled')===false) return;
      try {
        await webpush.sendNotification(subscriptionData(owner.get('subscription')),JSON.stringify({uid,tag,operations:true,...(service&&{kind:'service',body}),...(notice&&{...notice,kind:'incident'})}),{
          TTL:600,timeout:10000,topic:digest(tag).slice(0,32),urgency:'high',
          vapidDetails:{subject:'https://bokseong.github.io/bank/',...pair}
        });
        delivered.add(device.id);
      } catch(error) {
        const {status,expired,transient}=pushFailure(error);
        console.warn('admin_push_failed',{status});
        if (transient && error.code!=='invalid-argument') throw new Error('Temporary admin push failure');
        if (!expired) return;
        await db.runTransaction(async tx=>{
          const current=await tx.get(device.ref);
          if (current.updateTime?.isEqual(owner.updateTime)) tx.delete(device.ref);
        });
      }
    }));
    if (results.some(result=>result.status==='rejected')) throw Error('Push delivery failed');
  }));
  return {failed:deliveries.some(result=>result.status==='rejected'),delivered:[...delivered]};
}

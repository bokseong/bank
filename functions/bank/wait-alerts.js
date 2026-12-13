import { readProfile, profileRef } from './profile-path.js';
import { createHash, randomUUID } from 'node:crypto';
import webpush from 'web-push';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { activeLine, ownWaits, classStates, councilStates } from './booth-wait.js';
import { alertThresholds, dueTimes, extraTimes, preference } from './wait-policy.js';
import { normalizeRole, paymentRoles, hasBoothSession } from './bank-roles.js';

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
  const db=getFirestore(), user=(await readProfile(db, uid)).data();
  checkPersonalMode(user,request.auth);
  if (request.data?.uid !== undefined && request.data.uid !== uid) throw new HttpsError('failed-precondition','로그인 계정이 변경되었습니다.');
  const ref=db.collection('reservation/_alerts/waitAlertSettings').doc(uid), data=request.data || {};
  if (data.action==='read') return {settings:{enabled:true,...(await ref.get()).data()}, publicKey:(await keys()).publicKey};
  if (data.action==='connect') {
    if (data.uid !== uid) throw new HttpsError('failed-precondition','로그인 계정이 변경되었습니다.');
    const sub=subscriptionData(data.subscription);
    const device=db.collection('reservation/_alerts/waitPushDevices').doc(digest(sub.endpoint));
    return db.runTransaction(async tx=>{
      const [settings,registered,profile]=await tx.getAll(ref,device,await profileRef(db,uid,tx));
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
    const [profile,existing] = await tx.getAll(await profileRef(db, uid, tx),ref);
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

async function evaluate(row, observed) {
  if (!row.uid || row.status === 'held') return;
  const db=getFirestore(), ref=db.collection('reservation/_alerts/waitAlertProgress').doc(digest(JSON.stringify([row.boothId,row.id])));
  await db.runTransaction(async tx=>{
    const [stateDoc,settingsDoc]=await tx.getAll(ref,db.doc('reservation/_alerts/waitAlertSettings/'+row.uid));
    if (!settingsDoc.exists) return;
    const pref=preference(settingsDoc.data() || {},row.boothId);
    const state=stateDoc.data() || {};
    if (state.observed > observed) return;
    if (!pref.enabled && !stateDoc.exists) return;
    const due=pref.enabled ? dueTimes(row.ahead,state.ahead,state.sent || [],row.batchSize) : [];
    if (!due.length && state.ahead === (pref.enabled ? row.ahead : null)) return;
    tx.set(ref,{observed,ahead:pref.enabled ? row.ahead : null,sent:[...(state.sent || []),...due]});
    if (due.length) {
      const delivery=ref.collection('waitDeliveries').doc(String(Math.min(...due)));
      tx.create(delivery,{uid:row.uid,boothId:row.boothId,rowId:row.id,ahead:row.ahead,threshold:Math.min(...due)});
    }
  });
}
async function queueChanged(event,boothId) {
  const prev=event.data.before.data(),next=event.data.after.data();
  if (boothId !== 'council' && next?.uid && next.status !== prev?.status &&
      ['preparing','ready','picked_up'].includes(next.status)) {
    const db = getFirestore();
    const ticket = digest(JSON.stringify([boothId,event.params.id]));
    const delivery = db.doc(`reservation/_alerts/waitAlertProgress/${ticket}/waitDeliveries/status-${next.status}`);
    await db.runTransaction(async tx => {
      const [settings, existing] = await tx.getAll(db.doc('reservation/_alerts/waitAlertSettings/'+next.uid), delivery);
      if (settings.exists && !existing.exists && preference(settings.data(),boothId).enabled) {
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
  for(let i=0;i<affected.length;i+=25) await Promise.all(affected.slice(i,i+25).map(r=>evaluate(r,r.observed)));
}
export const classWaitChanged=onDocumentWritten({region,retry:true,document:'reservation/{boothId}/tickets/{id}'},e=>e.params.boothId==='council' ? null : queueChanged(e,e.params.boothId));
export const boothBatchSizeChanged=onDocumentWritten({region,retry:true,document:'info/booths/items/{boothId}'},async event=>{
  if (!event.data.after.exists || (event.data.before.get('batchSize') ?? 1) === (event.data.after.get('batchSize') ?? 1)) return;
  const rows=await activeLine(getFirestore(),event.params.boothId);
  for (let i=0;i<rows.length;i+=25) await Promise.all(rows.slice(i,i+25).map(row=>evaluate(row,row.observed)));
});
export const councilWaitChanged=onDocumentWritten({region,retry:true,document:'reservation/council/tickets/{id}'},e=>queueChanged(e,'council'));
export const waitPreferencesChanged=onDocumentWritten({region,retry:true,document:'reservation/_alerts/waitAlertSettings/{uid}'},async e=>{
  const rows=await ownWaits(getFirestore(),getFirestore(),e.params.uid);
  await Promise.all(rows.map(row=>evaluate(row,row.observed)));
});
export const sendWaitPush=onDocumentCreated({region,retry:true,document:'reservation/_alerts/waitAlertProgress/{ticket}/waitDeliveries/{id}'},async e=>{
  const ref=e.data.ref, job=e.data.data(), db=getFirestore();
  const [settings,user,devices,source] = await Promise.all([
    db.doc('reservation/_alerts/waitAlertSettings/'+job.uid).get(),readProfile(db, job.uid),
    db.collection('reservation/_alerts/waitPushDevices').where('uid','==',job.uid).get(),
    job.status ? db.doc(`reservation/${job.boothId}/tickets/${job.rowId}`).get() : activeLine(queueDb(job.boothId),job.boothId)
  ]);
  const pref=preference(settings.data() || {},job.boothId);
  if (!settings.exists || !pref.enabled || user.get('status')!=='active' || !paymentRoles.includes(normalizeRole(user.get('role')))) return;
  let message;
  if (job.status) {
    const reservation = source.data();
    if (reservation?.uid !== job.uid || reservation.status !== job.status) return;
    message = {booth:reservation.boothName,status:job.status,number:reservation.number};
  } else {
    const row=source.find(r=>r.id===job.rowId && r.uid===job.uid);
    const batchReminder = row?.batchSize > 1 && job.threshold === row.batchSize;
    const stillTimely = row && (row.ahead === job.ahead || (batchReminder && row.ahead > 1 && row.ahead < job.ahead));
    if (!stillTimely || !alertThresholds(row.batchSize).includes(job.threshold)) return;
    message = {booth:row.booth,ahead:row.ahead,batchReminder};
  }
  await sendToDevices(db,ref,devices,job.uid,message,'wait-'+e.params.ticket+'-'+e.params.id);
});

export const notifyBoothRefund=onDocumentCreated({region,retry:true,document:'bank/ledger/cancellationRequests/{id}'},async event=>{
  const request=event.data;
  const boothId=request.get('boothId');
  if (!boothId || (await request.ref.get()).get('status')!=='awaiting_consent') return;
  const db=getFirestore();
  const booth=await db.doc('info/booths/items/'+boothId).get();
  for (const uid of booth.get('managerUids') || []) {
    const [user,settings,devices]=await Promise.all([readProfile(db,uid),
      db.doc('reservation/_alerts/waitAlertSettings/'+uid).get(),
      db.collection('reservation/_alerts/waitPushDevices').where('uid','==',uid).get()]);
    if (user.get('status')!=='active' || normalizeRole(user.get('role'))!=='booth_rep' ||
        !preference(settings.data() || {},boothId).enabled || devices.empty) continue;
    await sendToDevices(db,request.ref,devices,uid,{booth:booth.get('name'),refund:true},'refund-'+request.id);
  }
});

export async function notifyTopupExpiry(db,ref) {
  const order=await ref.get();
  if(order.get('expiryNotice')!=='pending') return;
  const uid=order.get('uid');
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

async function sendToDevices(db,ref,devices,uid,message,tag) {
  const pair=await keys();
  async function deliver(device) {
    const done=ref.collection('devices').doc(device.id);
    const owner=randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const [receipt,latest] = await tx.getAll(done,device.ref);
      if (latest.get('uid') !== uid || !latest.updateTime?.isEqual(device.updateTime)) return false;
      if(message.topupExpired) {
        const [order,settings]=await tx.getAll(ref,db.doc('reservation/_alerts/waitAlertSettings/'+uid));
        if(order.get('uid')!==uid || order.get('status')!=='expired' || !settings.exists || settings.get('enabled')===false) return false;
      }
      const previous = receipt.data();
      if (previous?.state === 'processed') return false;
      if (previous?.state === 'sending' && previous.at?.toMillis() + 30000 > Date.now()) {
        throw new Error('Push delivery is still leased');
      }
      tx.set(done,{state:'sending',owner,at:FieldValue.serverTimestamp()});
      return true;
    });
    if (!claimed) return;
    const payload=JSON.stringify({uid,...message,tag});
    try {
      await webpush.sendNotification(device.get('subscription'),payload,{TTL:120,timeout:10000,
        topic:digest(tag).slice(0,32),urgency:'high',vapidDetails:{subject:'https://bokseong.github.io/bank/',...pair}});
    } catch(err) {
      if (![404,410].includes(err.statusCode)) {
        // No acknowledgement: retry with the same topic and notification tag.
        await db.runTransaction(async tx=>{
          if ((await tx.get(done)).get('owner')===owner) tx.update(done,{state:'retry'});
        });
        throw err;
      }
      await db.runTransaction(async tx=>{
        const latest=await tx.get(device.ref);
        if(latest.get('uid')===uid && latest.updateTime?.isEqual(device.updateTime)) tx.delete(device.ref);
      });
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
export async function alertAdministrators(db,tag,previous) {
  const admins=await db.collection('users').where('role','in',['admin1','admin']).get();
  const delivered=new Set(previous);
  const deliveries=await Promise.allSettled(admins.docs.map(async user=>{
    const uid=user.get('uid') || user.id;
    if (user.get('status')!=='active' || user.get('systemMerchant')) return;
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
        await webpush.sendNotification(subscriptionData(owner.get('subscription')),JSON.stringify({uid,tag,operations:true}),{
          TTL:600,timeout:10000,topic:digest(tag).slice(0,32),urgency:'high',
          vapidDetails:{subject:'https://bokseong.github.io/bank/',...pair}
        });
        delivered.add(device.id);
      } catch(error) {
        if (![404,410].includes(error.statusCode)) throw error;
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

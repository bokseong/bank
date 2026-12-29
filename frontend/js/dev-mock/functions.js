// 미리보기 전용 가짜 Cloud Functions. 화면에 필요한 응답만 흉내 낸다.
import { CALLS, DB } from "./data.js";
import { notifyChange, Timestamp } from "./firestore.js";
import { BINGO_HANDLERS } from "./bingo.js";
import { BOOTH_HANDLERS } from "./booth.js";

const HANDLERS = {
  listPaymentRecovery: () => ({scannedNow:true,rows:[],health:{checkedAt:Date.now(),counts:{},examples:[],accounts:12,transactions:6}}),
  listActivityLogs: ({step,report,exportPage,category:requested,incident}) => {
    if(incident){
      const row={ticket:'K7M3-8X2P',code:'BS-PAY-90',level:3,functionName:'processOrderPayment',
        status:incident.action==='update'?incident.status:'open',httpStatus:503,count:1,atKst:'2026-12-22T11:32:00+09:00'};
      return {rows:(!incident.ticket||incident.ticket===row.ticket)&&(!incident.code||incident.code==='PAY-90')&&
        (!incident.status||incident.status===row.status)?[row]:[]};
    }
    const accessRows=['google.com','passkey'].map((method,i)=>({
      id:'access-'+i,at:Date.now()-i*60000,action:'web_access',collection:'web',accessRole:'member',method
    }));
    if(!exportPage && requested==='access') return {rows:accessRows};
    if(!exportPage) return CALLS.listActivityLogs;
    if(step==='begin') return {id:report};
    if(step!=='page') return {ok:true};
    if(report==='cloud')return {rows:[{at:Date.now(),service:'example',severity:'INFO',status:200}],category:'cloud',done:true,count:1,cutoff:Date.now()};
    const category=['all','combined','access','payments','transactions','operations','reservations','reads'].includes(report)?report:'ledger';
    const rows=category==='access'?accessRows:category==='ledger' ? Object.entries(DB).filter(([key])=>key.startsWith('bank/ledger/transactions/'))
      .map(([key,r])=>({...r,transactionId:key.split('/').pop(),at:r.createdAt.toMillis()}))
      : [{id:'demo-'+category,at:Date.now(),action:'update',collection:category,actorName:'미리보기'}];
    const sales=['payment','reservation_payment','external_payment'], refunds=['refund','cancellation'];
    const types={sales,refunds,summary:[...sales,...refunds],credits:['topup','adjustment','topup_correction']}[report];
    const selected=types?rows.filter(r=>types.includes(r.type)):rows;
    return {rows:selected,category,done:true,count:selected.length,cutoff:Date.now(),booths:[]};
  },
  listPendingTopUpOrdersV2: ({reviewFilter,countsOnly,exportPage,studentId})=>{
    if(exportPage)return {rows:[{eventId:'demo',amount:4981,credited:0,corrected:0,state:'review_required'}],next:null};
    if(countsOnly)return {pending:2,waiting:0,expired:1,ambiguous:0,unresolved:4981,
      newCount:1,heldCount:0,online:1,active:1};
    const data=CALLS.listPendingTopUpOrdersV2;
    const orders=data.orders.filter(o=>!studentId || o.studentId===studentId);
    const linked=data.reviews.filter(r=>!studentId || r.order?.studentId===studentId);
    const reviews=reviewFilter==='held'?[]:linked;
    return {orders,orderCount:orders.length,reviews,reviewCount:reviews.length,newCount:linked.length,heldCount:0};
  },
  listCollectorAccounts: ({devicesOnly}) => devicesOnly ? {devices:[
    {id:"demo-device",status:"online",sync:"synced",lastHeartbeatAt:Date.now(),packages:["com.kakaobank.channel"]},
  ]} : ({
    accounts: Object.entries(DB)
      .filter(([path, user]) => path.startsWith("users/") && user.status === "active" &&
        !user.systemMerchant && ["admin1", "deposit_checker"].includes(user.role))
      .map(([path, user]) => ({
        uid: path.slice(6), email: path.slice(6) + "@example.test", name: user.name, role: user.role,
      })),
  }),
  registerCollectorDevice: () => { throw new Error("미리보기에서는 실제 수집기를 등록할 수 없습니다."); },
  waitAlertSettings: ({action, boothId, enabled, extra, inherit}) => {
    const key = 'preview-wait-alert-settings';
    const settings = JSON.parse(localStorage.getItem(key) || '{"enabled":true,"extra":[],"booths":{}}');
    if (action === 'save') {
      if (boothId && inherit) delete settings.booths[boothId];
      else if (boothId) settings.booths[boothId] = {enabled, extra};
      else {
        if (settings.enabled !== enabled || !enabled) {
          for (const booth of Object.values(settings.booths)) delete booth.enabled;
        }
        Object.assign(settings, {enabled, extra});
      }
      localStorage.setItem(key, JSON.stringify(settings));
    }
    return {settings};
  },
  updateUserAccess: ({ uid, role, status }) => { Object.assign(DB[`users/${uid}`], { role, status }); return { ok: true }; },
  releaseStudentId: ({ uid }) => { Object.assign(DB[`users/${uid}`], { studentId: "", status: "suspended" }); return { ok: true }; },
  adjustUserBalance: ({ uid, amount, memo, operationId }) => {
    const path = `bank/ledger/transactions/adjust-${operationId}`;
    if (!DB[path]) {
      DB[`users/${uid}`].balance += amount;
      DB[path] = { type: "adjustment", uid, amount, memo, participantUids: [uid], createdAt: Timestamp.now() };
    }
    return { ok: true };
  },
  ...BINGO_HANDLERS,
  ...BOOTH_HANDLERS,
  saveOperationalConfig: ({ config,boothPayments,resumeCollectors,festivalEnded }) => {
    const site=DB["info/site"];
    if(typeof festivalEnded==="boolean"){site.festivalEnded=festivalEnded;return {ok:true,festivalEnded};}
    if(resumeCollectors) Object.assign(site,{collectorPaused:false,collectorRecovered:false});
    else if(boothPayments) site.paymentStops={...site.paymentStops,[boothPayments.id]:boothPayments.paused};
    else Object.assign(site, config);
    return { ok: true };
  },
};
export const getFunctions = () => ({});
export const httpsCallable = (_f, name) => async (input = {}) => {
  await new Promise((r) => setTimeout(r, 250));
  if (HANDLERS[name]) { const data = HANDLERS[name](input); notifyChange(); return { data }; }
  return { data: typeof CALLS[name] === "function" ? CALLS[name](input) : CALLS[name] || {} };
};

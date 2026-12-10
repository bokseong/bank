import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getFirestore} from 'firebase-admin/firestore';
import {auditUid, withAuditDetails} from './audit-details.js';
import {getDatabase} from 'firebase-admin/database';
import {onDocumentWrittenWithAuthContext} from 'firebase-functions/v2/firestore';

const financial = new Set(['transactions','orders','cancellationRequests','refundRequests','reservationCheckouts','externalCheckouts','depositEvents','collectorDevices','externalMerchantSettlements']);
const technical = new Set(['operations','counters','studentIds','profileIds','topupAmountLocks','bankAccess','pickupArchives','waitAlertProgress','auditLogs','operationEvents','reservationEvents']);
const allowedValues = new Set(['status','role','balance','amount','type','currentStatus','paymentStatus','lastNumber','number','quantity','price','systemOpen','paymentsEnabled','refundEnabled','autoTopupEnabled','topupEnabled','acceptingReservations','breakActive','visible','enabled','category','floor','roomId','requestedPoints','workBooth','managerUids','boothUid','payerUid','transactionId','originalTransactionId','orderId','processedBy','managerUid','reservationNo','queueOrder','assigned','minPayment','maxPayment','currentAction','source','breakUntil','paymentMethod','menuPrice','lastEventId','operationKind','teamsAhead']);
const hash = value=>createHash('sha256').update(value).digest('hex');
const operationNames = {settings:'설정 변경', reopen:'예약 다시 받기', stop_new:'새 예약 마감', cancel_waiting:'재료 소진', break_start:'쉬는 시간 시작', break_extend:'쉬는 시간 연장', break_end:'쉬는 시간 종료'};
const region='asia-northeast3';

function category(root, collection, fields, database) {
  if (root==='reservations' || collection==='classReservations' || collection==='customerTickets' || collection==='notificationTokens') return 'reservations';
  if (root==='festivalBooths' && fields.length===1 && fields[0]==='lastNumber') return 'reservations';
  if (financial.has(root) || /^topup/i.test(root) || (root==='users' && fields.includes('balance') && !fields.includes('role'))) return 'transactions';
  if (database==='reservation' && root!=='settings' && root!=='staffProfiles') return 'reservations';
  return 'operations';
}
function details(data,fields) {
  const values = {};
  for (const field of fields) {
    if (!allowedValues.has(field)) continue;
    const value = data[field];
    if (typeof value === 'boolean' || Number.isFinite(value)) values[field] = value;
    else if (typeof value === 'string') values[field] = value.slice(0,160);
    else if (field === 'managerUids' && Array.isArray(value)) values[field] = value.filter(v=>typeof v === 'string').slice(0,100).map(v=>v.slice(0,128));
  }
  return values;
}
export function activityRecord(event,database) {
  const {before,after}=event.data;
  // Preserve the original audit categories, history keys and redaction rules.
  const physical = after.ref.path.split('/');
  if (physical.length === 2 && physical[0] === 'info' && physical[1] === 'internal') return null;
  let logical = physical;
  const [area, group, bucket, ...rest] = physical;
  if (area === 'reservation' && group === 'council') {
    database = 'reservation';
    logical = [bucket === 'tickets' ? 'reservations' : bucket, ...rest];
  } else if (area === 'reservation' && group !== '_alerts') {
    logical = ['festivalBooths', group, bucket === 'tickets' ? 'classReservations' : bucket, ...rest];
  } else if (area === 'info' && group === 'site') {
    logical = ['settings', 'config', ...physical.slice(2)];
  } else if (area === 'info' && group === 'settings') {
    logical = ['settings', ...rest];
  } else if (area === 'info' && group === 'booths') {
    logical = ['festivalBooths', ...rest];
  } else if (area === 'bank' || area === 'info' || area === 'reservation' || (area === 'users' && group === '_directory')) {
    logical = [bucket, ...rest];
  }
  const parts=logical, path=parts.join('/'), root=parts[0], collection=parts.at(-2);
  if (technical.has(root)) return null;
  const old=before.data() || {}, next=after.data() || {};
  const fields=[...new Set([...Object.keys(old),...Object.keys(next)])].filter(k=>!isDeepStrictEqual(old[k],next[k]));
  if (before.exists && after.exists && (fields.length===0 || (root==='reservations' && fields.every(k=>k==='relookupCount')))) return null;
  const at=Date.parse(event.time), key=String(at).padStart(13,'0')+'-'+hash(event.source+'|'+event.id);
  const action=!before.exists?'create':!after.exists?'delete':'update';
  const onsitePayment = action === 'create' && next.paymentMethod === 'onsite' && next.currentAction === 'payment_confirmed';
  const eventNo = onsitePayment ? 'onsite-'+parts.at(-1) : next.lastEventId;
  const transition = database==='reservation' && collection==='reservations' && eventNo && eventNo!==old.lastEventId && next.currentAction;
  let actorUid = null;
  if (event.authType === 'unknown' && event.authId) actorUid = event.authId;
  else if (transition && next.currentAction !== 'payment_confirmed') actorUid = next.handledBy;
  else if (fields.includes('adminChangeAt') || (root==='settings' && fields.includes('updatedAt'))) actorUid = next.updatedBy;
  else if (collection === 'classReservations') actorUid = before.exists ? next.handledBy : next.uid;
  else if (root === 'profileChangeRequests' && fields.includes('resolvedAt')) actorUid = next.resolvedBy;
  else if (root === 'transactions' && !before.exists) actorUid = next.processedBy || (next.type !== 'topup' ? next.payerUid : null);
  else if (!before.exists && collection === 'reservations' && next.currentAction === 'apply') actorUid = next.customerUid;
  else if (fields.includes('reviewedBy')) actorUid = next.reviewedBy;
  else if (fields.includes('confirmedBy')) actorUid = next.confirmedBy;
  // Document IDs can themselves be student IDs, device credentials or identifiers.
  const row={at,action,collection,database,resource:hash(database+'/'+path),actorUid:auditUid(actorUid),
    userUid:auditUid(next.customerUid || next.uid || next.payerUid || old.customerUid || old.uid || old.payerUid),
    userName:collection === 'reservations' ? next.studentName || old.studentName || null
      : root === 'users' || collection === 'classReservations' ? next.name || old.name || null : null,
    fields:fields.filter(k=>/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)),
    before:details(old,fields),after:details(next,fields)};
  const history = transition ? {
    actionVersion:next.actionVersion || 0, targetEventId:next.currentAction==='undo' ? old.lastEventId : null,
    eventNo,reservationId:parts.at(-1),reservationNo:next.reservationNo || null,type:next.currentAction,
    actorUid:actorUid || null,actorType: next.currentAction==='payment_confirmed' ? 'system' : actorUid===next.customerUid ? 'customer' : 'staff',
    occurredAt:at,undoable:!!next.undoState,lateSeconds: next.currentAction==='pickup' && old.missedAt?.toMillis
      ? Math.floor((at-old.missedAt.toMillis())/1000) : null
  } : null;
  const kind = database === 'reservation' && path === 'settings/event' && fields.includes('updatedAt') && operationNames[next.operationKind];
  const operation = kind ? {type:kind,actorUid:actorUid || null,actorNameSnapshot:actorUid || '',occurredAt:at,content:fields.join(', ')} : null;
  return {key,category:category(root,collection,fields,database),row,history,operation};
}
async function saveChange(event,database) {
  const entry=activityRecord(event,database);
  if (!entry) return;
  const row=await withAuditDetails(getFirestore(),entry.row);
  const updates={['audit/'+entry.category+'/entries/'+entry.key]:row};
  const historyDetails={actorNameSnapshot:row.actorName,userUid:row.userUid,userName:row.userName,occurredAtKst:row.atKst};
  if (entry.history) updates['audit/reservations/history/'+entry.history.eventNo]={...entry.history,...historyDetails};
  if (entry.operation) updates['audit/operations/history/'+entry.key]={...entry.operation,...historyDetails};
  await getDatabase().ref().update(updates);
}
export const auditBankWrites=onDocumentWrittenWithAuthContext({region,retry:true,document:'{path=**}'},e=>saveChange(e,'default'));

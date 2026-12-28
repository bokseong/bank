import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getFirestore} from 'firebase-admin/firestore';
import {auditUid, withAuditDetails} from './audit-details.js';
import {getDatabase} from 'firebase-admin/database';
import {onDocumentWrittenWithAuthContext} from 'firebase-functions/v2/firestore';

const financial = new Set(['transactions','orders','cancellationRequests','refundRequests','reservationCheckouts','externalCheckouts','depositEvents','collectorDevices','externalMerchantSettlements']);
const technical = new Set(['collectorHealth','admissionLeases','operations','counters','studentIds','profileIds','topupAmountLocks','bankAccess','pickupArchives','waitAlertProgress','auditLogs','operationEvents','reservationEvents']);
const allowedValues = new Set(['status','role','balance','amount','type','currentStatus','paymentStatus','lastNumber','number','quantity','price','systemOpen','festivalEnded','reservationsEnabled','onsitePaymentsEnabled','paymentsEnabled','refundEnabled','autoTopupEnabled','topupEnabled','acceptingReservations','breakActive','visible','enabled','category','floor','roomId','requestedPoints','workBooth','managerUids','boothUid','payerUid','transactionId','originalTransactionId','orderId','processedBy','managerUid','reservationNo','queueOrder','assigned','minPayment','maxPayment','currentAction','source','breakUntil','paymentMethod','menuPrice','lastEventId','operationKind','teamsAhead']);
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
// Keep business document IDs visible. Other IDs can be QR codes or device credentials.
function auditPath(parts) {
  const publicPaths = [
    /^users\/[^/]+$/,
    /^bank\/ledger\/(transactions|cancellationRequests|refundRequests)\/[^/]+$/,
    /^info\/(site|booths\/items\/[^/]+(?:\/staff\/refunds)?)$/,
    /^reservation\/[^/]+\/(tickets|settings)\/[^/]+$/,
  ];
  const path = parts.join('/');
  if (publicPaths.some(pattern => pattern.test(path))) return path;
  return parts.map((part, index) => {
    if (index % 2 === 0 || (index === 1 && ['bank','info','reservation','bingo'].includes(parts[0]))) return part;
    return 'id-' + hash(parts.slice(0,index + 1).join('/')).slice(0,20);
  }).join('/');
}

function details(data,fields,booth) {
  const values = {};
  for (const field of fields) {
    if (booth && field === 'products' && Array.isArray(data.products)) {
      values.products = data.products.slice(0,30).map(product => ({
        name: String(product?.name || '').slice(0,60),
        price: Number.isFinite(product?.price) ? product.price : null,
        soldOut: product?.soldOut === true,
        description: String(product?.description || '').slice(0,200),
      }));
      continue;
    }
    const boothFields = ['name','description','onsiteQrEnabled','reservationEnabled','acceptIssuedQr'];
    if (!allowedValues.has(field) && !(booth && boothFields.includes(field))) continue;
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
  // Never copy factor data or per-login session identifiers into RTDB.
  if (['operatorFactors','operatorSessions','paymentSecrets','paymentEnrollments','paymentApprovals','securityRequests','passkeys'].includes(physical[0])) return null;
  if (physical.length === 2 && physical[0] === 'info' && physical[1] === 'internal') return null;
  let logical = physical;
  const [area, group, bucket, ...rest] = physical;
  if (area==='reservation' && ['signals','customerSignals'].includes(bucket)) return null;
  if ((group==='_alerts' && bucket==='inboxes') || (group==='banners' && bucket==='uploads')) return null;
  // Namespace documents have no nested bucket. Keep their actual collection
  // instead of collapsing them into a single undefined path segment.
  if (physical.length === 2 && !(area === 'info' && group === 'site')) {
    logical = physical;
  } else if (area === 'reservation' && group === 'council') {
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
  const fields=[...new Set([...Object.keys(old),...Object.keys(next)])].filter(k=>!(root==='users' && k==='nameParts') && !isDeepStrictEqual(old[k],next[k]));
  if (before.exists && after.exists && (fields.length===0 || (root==='reservations' && fields.every(k=>k==='relookupCount')))) return null;
  const at=Date.parse(event.time), key=String(at).padStart(13,'0')+'-'+hash(event.source+'|'+event.id);
  const action=!before.exists?'create':!after.exists?'delete':'update';
  const onsitePayment = action === 'create' && next.paymentMethod === 'onsite' && next.currentAction === 'payment_confirmed';
  const eventNo = onsitePayment ? 'onsite-'+parts.at(-1) : next.lastEventId;
  const transition = database==='reservation' && collection==='reservations' && eventNo && eventNo!==old.lastEventId && next.currentAction;
  const booth = physical.length === 4 && physical.slice(0,3).join('/') === 'info/booths/items';
  let actorUid = null;
  if (event.authType === 'unknown' && event.authId && !event.authId.includes('@')) actorUid = event.authId;
  else if (booth && fields.includes('operatorChangedAt')) actorUid = next.updatedBy;
  else if (root === 'users' && fields.includes('appreciationCount')) actorUid = next.appreciationUpdatedBy;
  else if (root === 'users' && !before.exists && next.createdAt && after.updateTime?.isEqual(next.createdAt) && next.termsAcceptedAt) actorUid = next.uid;
  else if (root === 'cancellationRequests' && !before.exists) actorUid = next.requesterUid;
  else if (root === 'cancellationRequests' && fields.includes('status')) actorUid = next.consentedBy || next.declinedBy;
  else if (transition && next.currentAction !== 'payment_confirmed') actorUid = next.handledBy;
  else if (fields.includes('adminChangeAt') || (root==='settings' && fields.includes('updatedAt'))) actorUid = next.updatedBy;
  else if (collection === 'classReservations' && !before.exists) actorUid = next.uid;
  else if (collection === 'classReservations' && ['handledAt','handledBy'].some(key=>fields.includes(key))) actorUid = next.handledBy;
  else if (root === 'profileChangeRequests' && fields.includes('resolvedAt')) actorUid = next.resolvedBy;
  else if (root === 'transactions' && !before.exists) actorUid = ledgerActor(next);
  else if (!before.exists && collection === 'reservations' && next.currentAction === 'apply') actorUid = next.customerUid;
  else if (fields.includes('reviewedBy')) actorUid = next.reviewedBy;
  else if (fields.includes('confirmedBy')) actorUid = next.confirmedBy;
  // Document IDs can themselves be student IDs, device credentials or identifiers.
  const row={at,action,collection,database,documentPath:auditPath(physical),firestoreDatabase:event.database || '(default)',resource:hash(database+'/'+path),actorUid:auditUid(actorUid),
    userUid:auditUid(next.customerUid || next.uid || next.payerUid || old.customerUid || old.uid || old.payerUid),
    userName:collection === 'reservations' ? next.studentName || old.studentName || null
      : root === 'users' || collection === 'classReservations' ? next.name || old.name || null : null,
    fields:fields.filter(k=>/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)),
    before:details(old,fields,booth),after:details(next,fields,booth)};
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
function ledgerActor(data) {
  if (data.processedBy === 'mutual_consent') return auditUid(data.confirmedBy);
  if (data.processedBy) return auditUid(data.processedBy);
  return ['payment','reservation_payment'].includes(data.type) ? auditUid(data.payerUid) : null;
}

async function saveChange(event,database) {
  const entry=activityRecord(event,database);
  if (!entry) return;
  const db = getFirestore();
  if (!entry.row.actorUid && entry.row.collection === 'users' && entry.row.fields.includes('balance') &&
      entry.row.fields.includes('lastTransactionId')) {
    const id = event.data.after.data()?.lastTransactionId;
    if (typeof id === 'string' && id && !id.includes('/')) {
      const transaction = await db.collection('bank/ledger/transactions').doc(id).get();
      if (transaction.exists) entry.row.actorUid = ledgerActor(transaction.data());
    }
  }
  const row=await withAuditDetails(db,entry.row);
  const updates={['audit/'+entry.category+'/entries/'+entry.key]:row};
  if (entry.category==='transactions' || (entry.row.collection==='users' && entry.row.fields.includes('balance'))) {
    updates['internal/reconciliation/change']=entry.key;
    const doc=event.data.after, old=event.data.before;
    const source=doc.ref.path.split('/').at(-2);
    const next=doc.data()||{}, previous=old.data()||{};
    if(!doc.exists || (source==='transactions' && old.exists) ||
       next.state==='review_required' || previous.state==='review_required' ||
       (old.exists && (previous.status==='paid' || previous.transactionId) && previous.transactionId!==next.transactionId) ||
       (next.status==='paid' && !next.transactionId) || next.callbackState==='pending')
      updates['internal/reconciliation/forceFull']=entry.key;
  }
  const historyDetails={actorNameSnapshot:row.actorName,userUid:row.userUid,userName:row.userName,occurredAtKst:row.atKst};
  if (entry.history) updates['audit/reservations/history/'+entry.history.eventNo]={...entry.history,...historyDetails};
  if (entry.operation) updates['audit/operations/history/'+entry.key]={...entry.operation,...historyDetails};
  await getDatabase().ref().update(updates);
}
export const auditBankWrites=onDocumentWrittenWithAuthContext({region,retry:true,document:'{path=**}'},e=>saveChange(e,'default'));

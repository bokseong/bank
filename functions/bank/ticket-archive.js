import {pickupPolicy} from './pickup-policy.js';
import {checkOperations} from './reconciliation.js';
import {onSchedule} from 'firebase-functions/v2/scheduler';
import {getFirestore} from 'firebase-admin/firestore';
import {getDatabase} from 'firebase-admin/database';

const graceMs = 10 * 60000;

// Keep the short undo / late pickup window. Never delete a ticket that changed
// after the archive was read, or before RTDB has acknowledged the receipt.
export async function archiveTicket(snapshot, now = Date.now()) {
  const path = snapshot.ref.path.split('/');
  if (path.length !== 4 || path[0] !== 'reservation' || path[2] !== 'tickets') return;
  const data = snapshot.data();
  const council = path[1] === 'council';
  const status = council ? data.currentStatus : data.status;
  const updated = snapshot.updateTime;
  if (!['picked_up','cancelled','no_show'].includes(status) ||
      (council && status === 'picked_up') || now-updated.toMillis() < graceMs) return;
  const db=getFirestore(), rtdb=getDatabase();
  if (status==='no_show') {
    const policy=pickupPolicy((await db.doc('reservation/council/settings/event').get()).data());
    if (now-updated.toMillis()<policy.noShowListSeconds*1000) return;
  }
  const receipt = {status,uid:data.customerUid || data.uid || null,number:data.reservationNo ?? data.number ?? null,
    menu:data.menuName || data.menu || '',items:data.items || [],amount:data.menuPrice ?? null,
    paymentTransactionId:data.paymentTransactionId || null,bankRefundId:data.bankRefundId || null,
    processedBy:data.handledBy || data.updatedBy || null,at:updated.toMillis()};
  const version = updated.seconds+'-'+updated.nanoseconds;
  const key='audit/reservations/finished/'+path[1]+'/'+snapshot.id+'/'+version;
  await rtdb.ref(key).set(receipt);
  if (council && data.paymentTransactionId) {
    const job=await db.collection('bank/ledger/cancellationRequests').doc(data.paymentTransactionId).get();
    if (job.get('status')==='processing') return;
    await rtdb.ref('archivedPayments/'+data.paymentTransactionId).set(snapshot.id);
  }
  await db.runTransaction(async tx=>{
    const current=await tx.get(snapshot.ref);
    if (!current.exists || !current.updateTime.isEqual(updated)) return;
    // Preserve the final refund decision for retries after the ticket is removed.
    if (council && data.paymentTransactionId) {
      const job=db.collection('bank/ledger/cancellationRequests').doc(data.paymentTransactionId);
      const reversal=await tx.get(job);
      if (reversal.get('status')==='processing') return;

    }
    const tokens=await tx.get(snapshot.ref.collection('notificationTokens'));
    if (!council && data.uid) {
      const pointer=snapshot.ref.parent.parent.collection('customerTickets').doc(data.uid);
      if ((await tx.get(pointer)).get('rowId')===snapshot.id) {
        if (status === 'no_show' && data.source === 'onsite') {
          const orders = await tx.get(db.collection('bank/checkout/orders').where('payerUid','==',data.uid));
          for (const order of orders.docs) {
            if (!order.get('waitRowId') && order.get('festivalBoothId') === path[1] &&
                !order.get('bookingUid') && order.get('status') === 'paid' &&
                order.get('paidAt')?.toMillis() >= data.createdAt?.toMillis() &&
                order.get('paidAt')?.toMillis() <= updated.toMillis()) {
              tx.update(order.ref,{waitRowId:snapshot.id});
            }
          }
        }
        tx.delete(pointer);
      }
    }
    if (status === 'no_show' && receipt.uid) {
      tx.set(snapshot.ref.parent.parent.collection('missedReceipts').doc(snapshot.id),{uid:receipt.uid});
    }
    for (const token of tokens.docs) tx.delete(token.ref);
    tx.delete(snapshot.ref);
  });
}

export const archiveFinishedTickets=onSchedule({region:'asia-northeast3',schedule:'every 10 minutes',
  timeZone:'Asia/Seoul',timeoutSeconds:480,maxInstances:1},async()=>{
  const results=await Promise.allSettled([archiveTickets(),checkOperations()]);
  const failed=results.find(result=>result.status==='rejected');
  if (failed) throw failed.reason;
});

async function archiveTickets(){
  const tickets=getFirestore().collectionGroup('tickets');
  for (const [field,states] of [['status',['picked_up','cancelled','no_show']],['currentStatus',['cancelled','no_show']]]) {
    const query=tickets.where(field,'in',states).limit(100);
    let cursor;
    for (;;) {
      const page=await (cursor ? query.startAfter(cursor) : query).get();
      for (let i=0;i<page.size;i+=10) await Promise.all(page.docs.slice(i,i+10).map(row=>archiveTicket(row)));
      if (page.size < 100) break;
      cursor=page.docs.at(-1);
    }
  }
}

import { auditName, auditTimeKst } from './audit-details.js';

export function isFreePayment(entry) {
  return entry.type === 'payment' && entry.amount === 0 && entry.free === true &&
    Boolean(entry.orderId && entry.reservationId);
}

const channels = new Map([
  ["payment", "booth"],
  ["reservation_payment", "reservation"],
  ["external_payment", "external"],
]);

// The ledger document ID is the receipt/payment code. Keep the QR order or
// checkout reference separately so a reversal can be traced to the same sale.
export async function recordPaymentAudit(snapshot, db, rtdb) {
  const entry = snapshot.data();
  const reversed = entry.type === "cancellation" || entry.type === "refund";
  if (!reversed && !channels.has(entry.type)) return;

  const paymentCode = reversed ? entry.originalTransactionId : snapshot.id;
  let payment = entry;
  let event = entry.type;
  if (reversed) {
    const original = await db.collection("bank/ledger/transactions").doc(paymentCode).get();
    payment = original.data();
    if (!payment || !channels.has(payment.type)) throw new Error("Original payment unavailable");
    if (entry.cancellationRequestId) {
      const request = await db.collection("bank/ledger/cancellationRequests").doc(entry.cancellationRequestId).get();
      event = request.data()?.kind;
      if (!["refund", "cancellation"].includes(event)) throw new Error("Unknown reversal kind");
    }
  }

  const { payerUid, boothUid, boothName } = payment;
  if (!payerUid || !boothUid || !Number.isSafeInteger(entry.amount) || (entry.amount <= 0 && !isFreePayment(entry))) {
    throw new Error("Invalid payment ledger entry");
  }
  const at = entry.createdAt.toMillis();
  const payerName = await auditName(db, payerUid);
  const log = {
    transactionId: snapshot.id,
    paymentCode,
    channel: channels.get(payment.type),
    event,
    amount: entry.amount,
    payerUid,
    payerName,
    boothUid,
    boothName,
    fromUid: reversed ? boothUid : payerUid,
    toUid: reversed ? payerUid : boothUid,
    at,
    atKst: auditTimeKst(at),
  };
  for (const key of ["orderId", "checkoutId", "reservationId", "externalOrderId"]) {
    if (payment[key]) log[key] = payment[key];
  }
  // Re-delivery writes the same committed data at the same key. Propagate
  // failures to Eventarc so its retry policy applies.
  await rtdb.ref(`audit/transactions/payments/${snapshot.id}`).set(log);
}

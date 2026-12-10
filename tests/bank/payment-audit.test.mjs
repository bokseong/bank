import assert from "node:assert/strict";
import test from "node:test";
import { recordPaymentAudit } from "../../functions/bank/payment-audit.js";

for (const [type, channel, ids] of [
  ["payment", "booth", { orderId: "order" }],
  ["reservation_payment", "reservation", { checkoutId: "checkout", reservationId: "booking" }],
  ["external_payment", "external", { checkoutId: "checkout", externalOrderId: "external" }],
]) {
  test(channel + " payment and reversal audit", async () => {
    const sale = { type, payerUid: "student", boothUid: channel === "reservation" ? "reservation-system" : "shop",
      boothName: "부스", amount: 500, createdAt: { toMillis: () => 100 }, ...ids };
    const log = new Map();
    const rtdb = { ref: path => ({ set: value => log.set(path, value) }) };
    for (const kind of ["refund", "cancellation"]) {
      const records = { "bank/ledger/transactions/sale": sale, "bank/ledger/cancellationRequests/sale": { kind } };
      const db = { collection: c => ({ doc: id => ({ get: async () => ({
        exists: c === "users" && id === "student", id,
        get: field => c === "users" && id === "student" && field === "name" ? "학생" : undefined,
        data: () => records[c + "/" + id],
      }) }) }) };
      for (const [id, entry] of [["sale", sale], [kind, { ...sale, type: "cancellation", originalTransactionId: "sale", cancellationRequestId: "sale" }]]) {
        const snap = { id, data: () => entry };
        await recordPaymentAudit(snap, db, rtdb);
        await recordPaymentAudit(snap, db, rtdb);
        const row = log.get("audit/transactions/payments/" + id);
        assert.deepEqual(row, { transactionId: id, paymentCode: "sale", channel,
          event: id === "sale" ? type : kind, amount: 500, payerUid: "student",
          boothUid: sale.boothUid, boothName: "부스", payerName: "학생", at: 100, atKst: "1970-01-01T09:00:00.100+09:00", ...ids,
          fromUid: id === "sale" ? "student" : sale.boothUid,
          toUid: id === "sale" ? sale.boothUid : "student" });
      }
    }
    assert.equal(log.size, 3);
  });
}

test("non-payment ignored and RTDB failure propagated for retry", async () => {
  await recordPaymentAudit({ data: () => ({ type: "topup" }) });
  const data = () => ({ type: "payment", payerUid: "a", boothUid: "b", boothName: "부스",
    amount: 1, createdAt: { toMillis: () => 1 } });
  await assert.rejects(recordPaymentAudit({ id: "x", data }, {collection:()=>({doc:()=>({get:async()=>({exists:false,get:()=>undefined})})})}, {
    ref: () => ({ set: async () => { throw new Error("offline"); } }),
  }), /offline/);
});

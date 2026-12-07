import test from "node:test";
import assert from "node:assert/strict";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { processOrderPayment, createPaymentReversalRequest, respondPaymentReversal,
  requestReservationRefund, settleReservationRefund, listPaymentAudit } from "../index.js";

test("QR settlement, mutual refunds, reservation decisions and audit access", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, "demo-festival-bank");
  const db = getFirestore();
  const run = (fn, uid, data) => fn.run({ auth: { uid }, data });
  const user = (uid, role, balance) => db.doc("users/" + uid).set({ role, balance, status: "active" });
  const balance = async uid => (await db.doc("users/" + uid).get()).get("balance");
  await Promise.all([user("payer", "member", 1000), user("shop", "shop", 0),
    user("other", "member", 1000), user("admin", "admin2", 0), user("reservation-system", "booth", 1000)]);
  const orderId = "qrTestOrder123";
  const order = { amount: 300, shopUid: "shop", status: "pending", expiresAt: Timestamp.fromMillis(Date.now()+120000) };
  await db.doc("orders/" + orderId).set(order);
  const pay = uid => run(processOrderPayment, uid, { orderId });
  const [one, two] = await Promise.all([pay("payer"), pay("payer")]);
  assert.equal(one.transactionId, two.transactionId);
  assert.equal(await balance("payer"), 700);
  assert.equal(await balance("shop"), 300);
  await assert.rejects(pay("other"), { code: "already-exists" });
  const data = { transactionId: one.transactionId, kind: "refund" };
  await run(createPaymentReversalRequest, "payer", data);
  await assert.rejects(run(respondPaymentReversal, "payer", { ...data, approve: true }), { code: "permission-denied" });
  await run(respondPaymentReversal, "shop", { ...data, approve: true });
  await assert.rejects(run(respondPaymentReversal, "shop", { ...data, approve: true }));
  assert.equal(await balance("payer"), 1000);
  assert.equal(await balance("shop"), 0);
  await db.doc("orders/" + orderId).set({ ...order, expiresAt: Timestamp.fromMillis(1) });
  await assert.rejects(pay("payer"), { code: "failed-precondition" });
  await assert.rejects(run(listPaymentAudit, "payer", {}), { code: "permission-denied" });
  assert.ok(Array.isArray((await run(listPaymentAudit, "admin", {})).rows));
  for (const decision of ["approved", "declined"]) {
    const id = "reservation_" + decision;
    await db.doc("transactions/" + id).set({ type: "reservation_payment", payerUid: "payer", boothUid: "reservation-system",
      boothName: "예약", reservationId: "reservation123", participantUids: ["payer","reservation-system"], amount: 200 });
    const before = [await balance("payer"), await balance("reservation-system")];
    await assert.rejects(run(requestReservationRefund, "other", { transactionId: id }), { code: "permission-denied" });
    await run(requestReservationRefund, "payer", { transactionId: id });
    assert.equal(await balance("reservation-system"), before[1] - 200);
    const snap = await db.doc("cancellationRequests/" + id).get();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => String(url).endsWith("/authorizeBankRefund")
      ? Promise.resolve(Response.json({ decision, originalPaymentId: id })) : realFetch(url, options);
    try { await Promise.all([settleReservationRefund.run({ data: snap }), run(requestReservationRefund, "payer", { transactionId: id })]); }
    finally { globalThis.fetch = realFetch; }
    assert.equal((await snap.ref.get()).get("status"), decision);
    assert.equal(await balance("payer"), before[0] + (decision === "approved" ? 200 : 0));
    assert.equal(await balance("reservation-system"), before[1] - (decision === "approved" ? 200 : 0));
  }
  getDatabase().goOffline();
});

test("ordinary members can query their own Firestore ledger only", async t => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-festival-bank");
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const { initializeApp, deleteApp } = await import("firebase/app");
  const { getAuth, connectAuthEmulator, signInAnonymously } = await import("firebase/auth");
  const { getFirestore: clientDb, connectFirestoreEmulator, collection, where, query, getDocs, doc, getDoc, terminate } = await import("firebase/firestore");
  const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT, apiKey: "emulator-only" });
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://" + process.env.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
  const { user } = await signInAnonymously(auth);
  const client = clientDb(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  connectFirestoreEmulator(client, host, Number(port));
  t.after(async () => { await terminate(client); await deleteApp(app); });
  const server = getFirestore(), ref = collection(client, "transactions");
  await server.doc("users/" + user.uid).set({ role: "member", status: "active" });
  await server.doc("transactions/ownLog").set({ participantUids: [user.uid, "shop"] });
  await server.doc("transactions/otherLog").set({ participantUids: ["other", "shop"] });
  assert.equal((await getDocs(query(ref, where("participantUids", "array-contains", user.uid)))).size, 1);
  await assert.rejects(getDocs(ref), { code: "permission-denied" });
  await assert.rejects(getDoc(doc(ref, "otherLog")), { code: "permission-denied" });
  await server.doc("users/" + user.uid).update({ role: "admin2" });
  assert.ok((await getDocs(ref)).size >= 2);
});

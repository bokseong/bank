import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { processOrderPayment, createPaymentReversalRequest, respondPaymentReversal,
  requestReservationRefund, settleReservationRefund, listPaymentAudit, createKioskOrder, getKioskOrder, payExternalCheckout,
  listPaymentRecovery, retryPaymentRecovery, payReservationCheckout, ingestDepositNotificationV2, listPendingTopUpOrdersV2 } from "../index.js";

test("collector roles and unregistered app notifications require review", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const deviceId = "collector-test-device";
  await db.doc("users/checkAdmin").set({ role: "admin1", status: "active" });
  await db.doc("users/checkCollector").set({ role: "deposit_checker", status: "active" });
  await db.doc("users/checkMember").set({ role: "member", status: "active" });
  await db.doc("collectorDevices/" + deviceId).set({uid: "checkAdmin", status: "active", publicKeySpki: publicKey.export({type:"spki",format:"der"}).toString("base64"), allowedPackages: ["com.trusted.bank"]});
  const event = {deviceId, notificationKey: "notice-1", sourcePackage: "com.other.bank", receivedAt: Date.now(), amount: 9876, senderName: "", nonce: "nonce-one"};
  event.signature = sign("sha256", Buffer.from([event.deviceId,event.notificationKey,event.sourcePackage,event.receivedAt,event.amount,event.senderName,event.nonce].join("|")), privateKey).toString("base64");
  const request = {auth:{uid:"checkAdmin",token:{}},data:{event}};
  assert.equal((await ingestDepositNotificationV2.run(request)).state, "review_required");
  assert.equal((await ingestDepositNotificationV2.run(request)).state, "duplicate");
  const expired = {...event, receivedAt:Date.now()-5*60*60*1000};
  expired.signature = sign("sha256", Buffer.from([expired.deviceId,expired.notificationKey,expired.sourcePackage,expired.receivedAt,expired.amount,expired.senderName,expired.nonce].join("|")), privateKey).toString("base64");
  const staleRequest = {...request,data:{event:expired}};
  const staleResult = await ingestDepositNotificationV2.run(staleRequest);
  assert.equal(staleResult.state, "review_required");
  assert.equal(staleResult.reason, "notification_expired");
  assert.equal((await db.doc("depositEvents/"+staleResult.eventId).get()).get("transactionId"), undefined);
  assert.equal((await ingestDepositNotificationV2.run(staleRequest)).state,"duplicate");
  assert.ok((await listPendingTopUpOrdersV2.run({auth:{uid:"checkAdmin"},data:{}})).reviews.some(row => row.sourcePackage === "com.other.bank"));
  await assert.rejects(listPaymentRecovery.run({auth:{uid:"checkCollector"},data:{}}), {code:"permission-denied"});
  await assert.rejects(listPendingTopUpOrdersV2.run({auth:{uid:"checkMember"},data:{}}), {code:"permission-denied"});
});

test("QR settlement, mutual refunds, reservation decisions and audit access", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, "demo-festival-bank");
  const db = getFirestore();
  const run = (fn, uid, data) => fn.run({ auth: { uid }, data });
  const user = (uid, role, balance) => db.doc("users/" + uid).set({ role, balance, status: "active" });
  const balance = async uid => (await db.doc("users/" + uid).get()).get("balance");
  await Promise.all([user("payer", "member", 1000), user("shop", "shop", 0),
    user("other", "member", 1000), user("admin", "admin2", 0), user("reservation-system", "booth", 1000)]);
  await db.doc("externalMerchantRequests/shop").set({ status: "approved", merchantId: "ext_kiosk" });
  await db.doc("externalMerchants/ext_kiosk").set({ status: "active", ownerUid: "shop" });
  const kioskRequest = { orderId: "external_123", title: "축제 주문", amount: 100 };
  const [kiosk, duplicate] = await Promise.all([run(createKioskOrder, "shop", kioskRequest), run(createKioskOrder, "shop", kioskRequest)]);
  assert.equal(kiosk.orderId, duplicate.orderId);
  await assert.rejects(run(createKioskOrder, "shop", { ...kioskRequest, amount: 200 }), { code: "already-exists" });
  await assert.rejects(run(getKioskOrder, "payer", { orderId: kiosk.orderId }), { code: "permission-denied" });
  await run(processOrderPayment, "payer", { orderId: kiosk.orderId });
  assert.equal((await run(getKioskOrder, "shop", { orderId: kiosk.orderId })).status, "paid");
  await db.doc("externalCheckouts/" + "a".repeat(64)).set({status: "paid", payerUid: "payer"});
  await assert.rejects(run(payExternalCheckout, "other", {checkoutId: "a".repeat(64)}), {code: "already-exists"});
  await db.doc("reservationCheckouts/reservation123").set({status: "paid", payerUid: "payer"});
  await assert.rejects(run(payReservationCheckout, "other", {checkoutId: "reservation123"}), {code: "already-exists"});
  await user("payer", "member", 1000);
  await user("shop", "shop", 0);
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
  await assert.rejects(run(listPaymentRecovery, "admin", {}), { code: "permission-denied" });
  await user("admin1", "admin1", 0);
  const recovery = await run(listPaymentRecovery, "admin1", {});
  assert.ok(recovery.rows.some(row => row.kind === "audit" && row.id === one.transactionId));
  await run(retryPaymentRecovery, "admin1", {kind: "audit", id: one.transactionId});
  assert.equal((await getDatabase().ref(`paymentLogs/${one.transactionId}`).get()).val().amount, 300);
  assert.ok(!(await run(listPaymentRecovery, "admin1", {})).rows.some(row => row.kind === "audit" && row.id === one.transactionId));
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
  const { getFirestore: clientDb, connectFirestoreEmulator, collection, where, query, getDocs, doc, getDoc, setDoc, updateDoc, terminate } = await import("firebase/firestore");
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
  await server.doc("users/" + user.uid).update({ role: "shop" });
  const product = doc(client, "shops", user.uid, "products", "item");
  await setDoc(product, {name: "음식", price: 1000, active: true});
  await assert.rejects(updateDoc(product, {price: -1}), { code: "permission-denied" });
  await assert.rejects(updateDoc(product, {price: 1.5}), { code: "permission-denied" });
  await assert.rejects(updateDoc(product, {unexpected: true}), { code: "permission-denied" });
  await updateDoc(product, {price: 2000});
});

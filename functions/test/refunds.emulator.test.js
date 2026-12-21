import { verifiedUser } from './verified-user.js';
import { festivalDesk } from "../bank/festival-desk.js";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { processOrderPayment, createPaymentReversalRequest, respondPaymentReversal,
  requestReservationRefund, settleReservationRefund, listPaymentAudit,
  listPaymentRecovery, retryPaymentRecovery, payReservationCheckout, ingestDepositNotificationV2, listPendingTopUpOrdersV2 } from "../bank/index.js";

test("collector roles and unregistered app notifications require review", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  const db = getFirestore();
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const deviceId = "collector-test-device";
  await db.doc("users/checkAdmin").set({ role: "admin1", status: "active" });
  await db.doc("users/checkCollector").set({ role: "deposit_checker", status: "active" });
  await db.doc("users/checkMember").set({ role: "member", status: "active" });
  await db.doc("bank/topup/collectorDevices/" + deviceId).set({uid: "checkAdmin", status: "active", publicKeySpki: publicKey.export({type:"spki",format:"der"}).toString("base64"), allowedPackages: ["com.trusted.bank"]});
  const event = {deviceId, notificationKey: "notice-1", sourcePackage: "com.other.bank", receivedAt: Date.now(), amount: 9876, senderName: "", nonce: "nonce-one"};
  event.signature = sign("sha256", Buffer.from([event.deviceId,event.notificationKey,event.sourcePackage,event.receivedAt,event.amount,event.senderName,event.nonce].join("|")), privateKey).toString("base64");
  await assert.rejects(ingestDepositNotificationV2.run({auth:{uid:"checkAdmin",token:{email_verified:true,}},data:{event}}), {code:"permission-denied"});
  const request = {auth:{uid:"checkCollector",token:{email_verified:true,collector:true}},data:{event,collectorUid:"checkCollector"}};
  await assert.rejects(ingestDepositNotificationV2.run(request), {code:"permission-denied"});
  await db.doc("bank/topup/collectorDevices/" + deviceId).update({uid:"checkCollector"});
  await assert.rejects(ingestDepositNotificationV2.run({...request,data:{event,collectorUid:"checkAdmin"}}), {code:"permission-denied"});
  assert.equal((await ingestDepositNotificationV2.run(request)).state, "review_required");
  assert.equal((await ingestDepositNotificationV2.run(request)).state, "duplicate");
  assert.ok((await listPendingTopUpOrdersV2.run({auth:{uid:"checkAdmin",token:{email_verified:true}},data:{}})).reviews.some(row => row.sourcePackage === "com.other.bank"));
  await assert.rejects(listPaymentRecovery.run({auth:{uid:"checkCollector",token:{email_verified:true}},data:{}}), {code:"permission-denied"});
  await assert.rejects(listPendingTopUpOrdersV2.run({auth:{uid:"checkMember",token:{email_verified:true}},data:{}}), {code:"permission-denied"});
});

test("QR settlement, mutual refunds, reservation decisions and audit access", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, "demo-festival-bank");
  const db = getFirestore();
  const run = (fn, uid, data) => fn.run({ auth: { uid, token:{email_verified:true,auth_time:1} }, data });
  const user = (uid, role, balance) => db.doc("users/" + uid).set({ role, balance, status: "active" });
  const balance = async uid => (await db.doc("users/" + uid).get()).get("balance");
  await Promise.all([user("payer", "member", 1000), user("shop", "shop", 0),
    user("other", "member", 1000), user("admin", "admin2", 0), user("reservation-system", "booth", 1000)]);
  await db.doc("bank/checkout/reservationCheckouts/reservation123").set({status: "paid", payerUid: "payer"});
  await assert.rejects(run(payReservationCheckout, "other", {checkoutId: "reservation123"}), {code: "already-exists"});
  await user("payer", "member", 1000);
  await db.doc("users/shop").set({role:"settlement",systemMerchant:true,status:"active",balance:0});
  await db.doc("info/booths/items/old-shop").set({name:"Shop",merchantUid:"shop"});
  await user("admin1","admin1",0);
  const orderId = "qrTestOrder123";
  const order = { amount: 300, shopUid: "shop", status: "pending", expiresAt: Timestamp.fromMillis(Date.now()+120000) };
  await db.doc("bank/checkout/orders/" + orderId).set(order);
  const pay = uid => run(processOrderPayment, uid, { orderId });
  const [one, two] = await Promise.all([pay("payer"), pay("payer")]);
  assert.equal(one.transactionId, two.transactionId);
  assert.equal(await balance("payer"), 700);
  assert.equal(await balance("shop"), 300);
  await assert.rejects(pay("other"), { code: "already-exists" });
  const data = { transactionId: one.transactionId, kind: "refund" };
  await run(createPaymentReversalRequest, "payer", data);
  await assert.rejects(run(respondPaymentReversal, "payer", { ...data, approve: true }), { code: "permission-denied" });
  await run(festivalDesk, "admin1", {action:"refund",boothId:"old-shop",saleId:one.transactionId});
  await assert.rejects(run(respondPaymentReversal, "shop", { ...data, approve: true }));
  assert.equal(await balance("payer"), 1000);
  assert.equal(await balance("shop"), 0);
  await db.doc("bank/checkout/orders/" + orderId).set({ ...order, expiresAt: Timestamp.fromMillis(1) });
  await assert.rejects(pay("payer"), { code: "failed-precondition" });
  await assert.rejects(run(listPaymentAudit, "payer", {}), { code: "permission-denied" });
  await assert.rejects(run(listPaymentAudit,"admin",{}),{code:"permission-denied"});
  await assert.rejects(run(listPaymentRecovery, "admin", {}), { code: "permission-denied" });
  await user("admin1", "admin1", 0);
  const recovery = await run(listPaymentRecovery, "admin1", {});
  assert.ok(recovery.rows.some(row => row.kind === "audit" && row.id === one.transactionId));
  await run(retryPaymentRecovery, "admin1", {kind: "audit", id: one.transactionId});
  assert.equal((await getDatabase().ref(`audit/transactions/payments/${one.transactionId}`).get()).val().amount, 300);
  assert.ok(!(await run(listPaymentRecovery, "admin1", {})).rows.some(row => row.kind === "audit" && row.id === one.transactionId));
  for (const decision of ["approved", "declined"]) {
    const id = "reservation_" + decision;
    await db.doc("bank/ledger/transactions/" + id).set({ type: "reservation_payment", payerUid: "payer", boothUid: "reservation-system",
      boothName: "예약", reservationId: "reservation123", participantUids: ["payer","reservation-system"], amount: 200 });
    await db.doc("reservation/council/tickets/reservation123").set({
      customerUid:"payer", paymentTransactionId:id, paymentStatus:"paid", menuPrice:200, currentStatus:"waiting"
    });
    const before = [await balance("payer"), await balance("reservation-system")];
    await assert.rejects(run(requestReservationRefund, "other", { transactionId: id }), { code: "permission-denied" });
    await run(requestReservationRefund, "payer", { transactionId: id });
    assert.equal(await balance("reservation-system"), before[1]);
    const respond=action=>run(festivalDesk,"admin1",{boothId:"council",saleId:id,action});
    const pending=await db.doc("bank/ledger/cancellationRequests/" + id).get();
    await settleReservationRefund.run({data:pending});
    assert.equal((await pending.ref.get()).get("status"),"awaiting_consent");
    if (decision==="declined") {
      assert.equal((await respond("declineRefund")).status,"declined");
      await assert.rejects(respond("refund"),{code:"failed-precondition"});
      assert.equal(await balance("reservation-system"),before[1]);
      assert.equal(await balance("payer"),before[0]);
      continue;
    }
    await respond("refund");
    assert.equal(await balance("reservation-system"), before[1] - 200);
    const snap = await db.doc("bank/ledger/cancellationRequests/" + id).get();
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
  const { getAuth, connectAuthEmulator } = await import("firebase/auth");
  const { getFirestore: clientDb, connectFirestoreEmulator, collection, where, query, getDocs, doc, getDoc, setDoc, updateDoc, terminate } = await import("firebase/firestore");
  const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT, apiKey: "emulator-only" });
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://" + process.env.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
  const { user } = await verifiedUser(auth);
  const client = clientDb(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  connectFirestoreEmulator(client, host, Number(port));
  t.after(async () => { await terminate(client); await deleteApp(app); });
  const server = getFirestore(), ref = collection(client, "bank/ledger/transactions");
  await server.doc("users/" + user.uid).set({ role: "member", status: "active" });
  await server.doc("bank/ledger/transactions/ownLog").set({ participantUids: [user.uid, "shop"] });
  await server.doc("bank/ledger/transactions/otherLog").set({ participantUids: ["other", "shop"] });
  assert.equal((await getDocs(query(ref, where("participantUids", "array-contains", user.uid)))).size, 1);
  const cancellations=collection(client,'bank/ledger/cancellationRequests');
  const ownRequest=doc(cancellations,'rule-own-request'), otherRequest=doc(cancellations,'rule-other-request');
  await server.doc(ownRequest.path).set({participantUids:[user.uid]});
  await server.doc(otherRequest.path).set({participantUids:['another-user']});
  assert.ok((await getDoc(ownRequest)).exists());
  await assert.rejects(getDoc(otherRequest),{code:'permission-denied'});
  await assert.rejects(getDocs(cancellations),{code:'permission-denied'});
  assert.equal((await getDocs(query(cancellations,where('participantUids','array-contains',user.uid)))).size,1);
  await server.doc('reservation/council/settings/event').set({notice:'test'});
  await assert.rejects(getDoc(doc(client,'reservation','council','settings','event')),{code:'permission-denied'});
  await server.doc('users/'+user.uid).update({role:'admin1'});
  assert.ok((await getDoc(otherRequest)).exists());
  assert.ok((await getDocs(cancellations)).size>=2);
  assert.equal((await getDoc(doc(client,'reservation','council','settings','event'))).get('notice'),'test');
  await server.doc('users/'+user.uid).update({role:'member',status:'suspended'});
  await assert.rejects(getDoc(ownRequest),{code:'permission-denied'});
  await assert.rejects(getDoc(doc(ref,'ownLog')),{code:'permission-denied'});
  await server.doc('users/'+user.uid).update({status:'active'});
  await assert.rejects(getDocs(ref), { code: "permission-denied" });
  await assert.rejects(getDoc(doc(ref, "otherLog")), { code: "permission-denied" });
  await server.doc("users/" + user.uid).update({ role: "admin2" });
  for (const booth of ['council', 'council-photo', 'council-keyring', 'council-donate', 'other-booth']) {
    for (const path of [`reservation/${booth}/signals/queue`, `info/booths/items/${booth}/staff/refunds`]) {
      await server.doc(path).set({ revision: 1 });
      const read = getDoc(doc(client, path));
      if (booth === 'council-donate' || booth === 'other-booth') {
        await assert.rejects(read, {code:'permission-denied'});
      } else {
        assert.equal((await read).get('revision'), 1);
      }
    }
  }
  await assert.rejects(getDocs(ref), {code:"permission-denied"});
  await server.doc("users/" + user.uid).update({ role: "shop" });
  await server.doc('users/2099').set({uid:user.uid,role:'member',status:'active'});
  await server.doc('users/_directory/profileIds/'+user.uid).set({profileId:'2099'});
  assert.equal((await getDoc(doc(client,'users','2099'))).data().uid,user.uid);
  await assert.rejects(getDoc(doc(client,'users','2199')), {code:'permission-denied'});
  await assert.rejects(setDoc(doc(client,'users','_directory','profileIds',user.uid),{profileId:'2199'}), {code:'permission-denied'});
  const product = doc(client, "bank/checkout/shops", user.uid, "products", "item");
  await assert.rejects(setDoc(product, {name: "음식", price: 1000, active: true}), {code:"permission-denied"});
  await assert.rejects(updateDoc(product, {price: -1}), { code: "permission-denied" });
  await assert.rejects(updateDoc(product, {price: 1.5}), { code: "permission-denied" });
  await assert.rejects(updateDoc(product, {unexpected: true}), { code: "permission-denied" });
  await assert.rejects(updateDoc(product, {price: 2000}), {code:"permission-denied"});
});

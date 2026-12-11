import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { registerCollectorDevice } from "../bank/index.js";

test("only an active grade-one admin can enroll an eligible collector", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-festival-bank");
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const db = getFirestore(), auth = getAuth();
  const actor = "registration-admin", target = "registration-owner", email = "collector@example.org";
  const actorRef = db.doc("users/admin1-2999"), targetRef = db.doc("users/3101");
  await db.doc("users/_directory/profileIds/" + actor).set({profileId:actorRef.id});
  await db.doc("users/_directory/profileIds/" + target).set({profileId:targetRef.id});
  await actorRef.set({uid:actor, role:"admin1", status:"active"});
  await targetRef.set({uid:target, role:"deposit_checker", status:"active"});
  await auth.createUser({uid:target, email});
  await auth.setCustomUserClaims(target, {otherClaim:true});
  const key = generateKeyPairSync("rsa", {modulusLength:2048}).publicKey.export({format:"der",type:"spki"}).toString("base64");
  const data = {email, deviceId:"01abcdef", publicKeySpki:key, allowedPackages:["bank.sample"]};
  const ref = db.doc("bank/topup/collectorDevices/" + data.deviceId);
  const request = {auth:{uid:actor, token:{}}, data};
  const call = (input = data) => registerCollectorDevice.run({...request, data:input});
  await assert.rejects(registerCollectorDevice.run({data}), {code:"unauthenticated"});
  await assert.rejects(registerCollectorDevice.run({...request, app:{alreadyConsumed:true}}), {code:"unauthenticated"});
  for (const role of ["admin2","admin3","deposit_checker","booth_rep","teacher","member"]) {
    await actorRef.update({role});
    await assert.rejects(call(), {code:"permission-denied"});
  }
  await actorRef.update({role:"admin1", status:"suspended"});
  await assert.rejects(call(), {code:"permission-denied"});
  await actorRef.update({status:"active"});
  await targetRef.update({role:"member"});
  await assert.rejects(call(), {code:"failed-precondition"});
  await targetRef.update({role:"deposit_checker"});
  await auth.updateUser(target,{disabled:true});
  await assert.rejects(call(), {code:"failed-precondition"});
  await auth.updateUser(target,{disabled:false});
  for (const wrong of [{publicKeySpki:"broken"}, {deviceId:"a/b"}, {allowedPackages:["*"]}]) {
    await assert.rejects(call({...data,...wrong}), {code:"invalid-argument"});
  }
  assert.equal((await ref.get()).exists, false);
  assert.deepEqual((await auth.getUser(target)).customClaims, {otherClaim:true});
  await Promise.all([call(), call()]);
  const snap = await ref.get();
  assert.equal(snap.get("status"), "active");
  assert.equal(snap.get("uid"), target);
  assert.equal(snap.get("updatedBy"), actor);
  assert.deepEqual((await auth.getUser(target)).customClaims, {otherClaim:true, collector:true});
  await call();
  assert.ok(snap.updateTime.isEqual((await ref.get()).updateTime));
  await assert.rejects(call({...data,allowedPackages:["bank.changed"]}), {code:"already-exists"});
  const differentKey = generateKeyPairSync("ec", {namedCurve:"prime256v1"}).publicKey.export({format:"der",type:"spki"}).toString("base64");
  await assert.rejects(call({...data,publicKeySpki:differentKey}), {code:"already-exists"});
  await ref.update({status:"disabled"});
  await assert.rejects(call(), {code:"already-exists"});
  assert.equal((await ref.get()).get("status"), "disabled");
  // Recover after an interrupted claim grant and support a second device.
  const second = {...data,deviceId:"cafebabe",publicKeySpki:differentKey};
  const pending = db.doc("bank/topup/collectorDevices/" + second.deviceId);
  await pending.set({uid:target,publicKeySpki:differentKey,allowedPackages:data.allowedPackages,status:"pending"});
  await targetRef.update({role:"admin1"});
  await call(second);
  assert.equal((await pending.get()).get("status"), "active");
});

import { createPublicKey } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { normalizeRole } from "./bank-roles.js";
import { readProfile } from "./profile-path.js";

const collectorRoles = ["admin1", "admin", "deposit_checker"];

function eligibleProfile(profile) {
  return profile.exists && profile.get("status") === "active" && !profile.get("systemMerchant") &&
    collectorRoles.includes(profile.get("role"));
}

export async function collectorAccounts(db) {
  const snapshot = await db.collection("users").where("role", "in", collectorRoles).get();
  const profiles = new Map();
  for (const profile of snapshot.docs) {
    if (eligibleProfile(profile)) profiles.set(profile.get("uid") || profile.id, profile);
  }
  // Firestore holds the role. Firebase Authentication holds the current sign-in email.
  const identifiers = Array.from(profiles.keys(), uid => ({uid}));
  const accounts = [];
  for (let start = 0; start < identifiers.length; start += 100) {
    const {users} = await getAuth().getUsers(identifiers.slice(start, start + 100));
    for (const user of users) {
      if (user.disabled || !user.email) continue;
      const profile = profiles.get(user.uid);
      accounts.push({
        uid: user.uid, email: user.email, name: profile.get("name") || "",
        role: normalizeRole(profile.get("role")),
      });
    }
  }
  accounts.sort((a, b) => a.name.localeCompare(b.name, "ko") || a.email.localeCompare(b.email));
  return {accounts};
}

function invalid(message) {
  throw new HttpsError("invalid-argument", message);
}

function readRegistration(input) {
  const email = typeof input?.email === "string" ? input.email.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("담당 계정 이메일을 확인하세요.");
  const deviceId = typeof input.deviceId === "string" ? input.deviceId.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{1,16}$/.test(deviceId)) invalid("앱에 표시된 기기 ID를 입력하세요.");
  const packages = input.allowedPackages;
  if (!Array.isArray(packages) || !packages.length || packages.length > 32 ||
      packages.some(p => typeof p !== "string" || p.length > 160 || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(p))) {
    invalid("허용할 은행 앱의 패키지명을 정확히 입력하세요.");
  }
  const raw = input.publicKeySpki;
  if (typeof raw !== "string" || raw.length > 4096) invalid("수집기 공개키를 확인하세요.");
  const publicKeySpki = raw.replace(/\s/g, "");
  try {
    const key = createPublicKey({key: Buffer.from(publicKeySpki, "base64"), format: "der", type: "spki"});
    if (key.export({format:"der", type:"spki"}).toString("base64") !== publicKeySpki ||
        !(key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048 ||
          key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1")) throw new Error();
  } catch {
    invalid("앱의 ‘수집기 공개키(등록용)’ 값을 전체 복사해 주세요.");
  }
  return {email, deviceId, publicKeySpki, allowedPackages: [...new Set(packages)].sort()};
}

export async function registerDevice(db, request, requireActiveRole) {
  const authorize = tx => requireActiveRole(request, ["admin1"], tx);
  await authorize();
  const {email, deviceId, publicKeySpki, allowedPackages} = readRegistration(request.data);
  const auth = getAuth();
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code === "auth/user-not-found") throw new HttpsError("not-found", "이 이메일로 가입한 계정을 찾을 수 없습니다.");
    throw error;
  }
  if (request.data.uid !== undefined && request.data.uid !== user.uid) {
    throw new HttpsError("failed-precondition", "담당 계정이 변경되었습니다. 목록을 새로고침한 뒤 다시 선택하세요.");
  }
  const ref = db.collection("bank/topup/collectorDevices").doc(deviceId);
  const updatedBy = request.auth.uid;
  const timestamp = FieldValue.serverTimestamp();
  async function writeDevice(activate) {
    return db.runTransaction(async tx => {
      await authorize(tx);
      const profile = await readProfile(db, user.uid, tx);
      if (!eligibleProfile(profile)) {
        throw new HttpsError("failed-precondition", "담당 계정은 활성 상태인 1급 관리자 또는 입금 확인 담당자여야 합니다.");
      }
      const snap = await tx.get(ref);
      if (!snap.exists) {
        if (activate) throw new HttpsError("aborted", "기기 등록이 취소되었습니다.");
        tx.create(ref, {uid:user.uid, email:user.email, publicKeySpki, allowedPackages, status:"pending",
          createdAt:timestamp, updatedAt:timestamp, updatedBy});
        return;
      }
      const existing = snap.data();
      const samePackages = Array.isArray(existing.allowedPackages) &&
        JSON.stringify([...new Set(existing.allowedPackages)].sort()) === JSON.stringify(allowedPackages);
      if (existing.uid !== user.uid || existing.publicKeySpki !== publicKeySpki || !samePackages ||
          !["active","pending"].includes(existing.status)) {
        throw new HttpsError("already-exists", "이 기기 ID에 다른 등록 정보가 있거나 사용이 중지되어 있습니다.");
      }
      if (activate && existing.status === "pending") tx.update(ref, {status:"active", updatedAt:timestamp, updatedBy});
    });
  }
  if (user.disabled) throw new HttpsError("failed-precondition", "사용이 중지된 계정입니다.");
  // Pending devices cannot submit deposits. An identical retry completes an interrupted registration.
  await writeDevice(false);
  const current = await auth.getUser(user.uid);
  if (current.disabled || current.email !== user.email) throw new HttpsError("failed-precondition", "담당 계정 정보가 변경되었습니다.");
  if (current.customClaims?.collector !== true) {
    await auth.setCustomUserClaims(user.uid, {...current.customClaims, collector:true});
  }
  await writeDevice(true);
  return {deviceId};
}

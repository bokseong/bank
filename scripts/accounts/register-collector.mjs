import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const [email, deviceId, publicKeySpki, packageList] = process.argv.slice(2);
if (!email || !deviceId || !publicKeySpki || !packageList || packageList.trim() === "*") {
  console.error("사용법: node scripts/accounts/register-collector.mjs <collector-email> <device-id> <public-key-spki-base64> <은행앱-package,은행앱-package>");
  process.exit(1);
}
initializeApp({ credential: applicationDefault(), projectId: "hs-bokseong" });
const auth = getAuth(), db = getFirestore();
const user = await auth.getUserByEmail(email);
const route = await db.collection('users/_directory/profileIds').doc(user.uid).get();
const profile = await db.collection('users').doc(route.get('profileId') || user.uid).get();
if (!profile.exists || (profile.get("uid") || profile.id) !== user.uid || !["admin1", "admin", "deposit_checker"].includes(profile.data().role) || profile.get("systemMerchant") || profile.data().status !== 'active') {
  throw new Error('수집기 계정은 활성 상태의 1급 관리자 또는 입금 확인 담당자여야 합니다.');
}
await auth.setCustomUserClaims(user.uid, { ...(user.customClaims || {}), collector: true });
const allowedPackages = packageList.split(",").map((item) => item.trim()).filter(Boolean);
if (!allowedPackages.length) throw new Error("최소 한 개의 은행 앱 package name을 등록해야 합니다.");
await db.doc(`bank/topup/collectorDevices/${deviceId}`).set({
  uid: user.uid,
  email,
  publicKeySpki,
  allowedPackages,
  status: "active",
  createdAt: FieldValue.serverTimestamp(),
  updatedAt: FieldValue.serverTimestamp(),
}, { merge: true });
console.log(`수집기 등록 완료: ${deviceId}`);
console.log("이미 로그인되어 있던 Android 수집기는 로그아웃 후 다시 로그인해 collector 권한 토큰을 갱신하세요.");

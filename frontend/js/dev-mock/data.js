// 미리보기 모드의 가짜 데이터. 화면을 확인하고 싶은 상황에 맞게 자유롭게 고쳐도 된다.
import { Timestamp } from "./firestore.js";
import { ROLE } from "./public/role.js";

// 등급은 학생회 부스·부스 지도 미리보기와 함께 쓴다(public/role.js).
export { ROLE };
export const ME = "me";

const now = Date.now();
const ago = (minutes) => Timestamp.fromMillis(now - minutes * 60000);

export const DB = {
  "info/site": {
    festivalName: "복성고 축제은행",
    announcement: "오늘 축제는 오후 4시까지 운영합니다.",
    systemOpen: true, paymentsEnabled: true, topupEnabled: true, autoTopupEnabled: true, refundEnabled: true,
    minPayment: 100, maxPayment: 20000, maxTopupAmount: 50000, qrExpirySeconds: 180, topupOrderExpirySeconds: 60,
    bankAccountLabel: "학생회 운영 계좌", bankAccountNumber: "3333-01-1234567",
  },
  [`users/${ME}`]: {
    name: ROLE === "shop" ? "2학년 3반 떡볶이" : "김도영", studentId: ROLE === "teacher" ? "" : "20317", isTeacher: ROLE === "teacher",
    role: ROLE, status: "active", balance: 12500, createdAt: ago(9000),
    // 2급 관리자는 학생회 부스 현장 담당으로 배정된 상태로 보여 준다.
    ...(ROLE === "field_admin" ? { workBooth: "council" } : {}),
  },
};

const people = [
  ["김민준", "member"], ["이서연", "member"], ["박도윤", "shop"], ["최지우", "member"], ["정하준", "field_admin"], ["강서아", "member"],
  ["1학년 1반 슬러시", "shop"], ["윤지호", "deposit_checker"], ["장예린", "member"], ["임시우", "member"], ["한유나", "member"], ["오태윤", "booth_rep"], ["서지안", "admin3"],
];
people.forEach(([name, role], i) => {
  DB[`users/u${i}`] = { name, studentId: String(10101 + i * 7), role, status: i === 9 ? "suspended" : "active", balance: (i * 3700) % 20000, createdAt: ago(8000 - i * 300) };
});

const transactions = [
  { type: "payment", boothName: "2학년 3반 떡볶이", amount: 3000, payerUid: ME, boothUid: "u2" },
  { type: "topup", amount: 10000, uid: ME },
  { type: "payment", boothName: "1학년 1반 슬러시", amount: 1500, payerUid: ME, boothUid: "u6" },
  { type: "reservation_payment", boothName: "학생회 부스", amount: 4000, payerUid: ME, boothUid: "u2" },
  { type: "refund", boothName: "2학년 3반 떡볶이", amount: 3000, payerUid: ME, boothUid: "u2" },
  { type: "adjustment", amount: 2000, uid: ME, memo: "환전소 수기 정산" },
];
transactions.forEach((t, i) => {
  DB[`bank/ledger/transactions/t${i}`] = { memo: "", participantUids: [t.payerUid || t.uid, t.boothUid].filter(Boolean), createdAt: ago(i * 37 + 5), ...t };
});

["떡볶이", "순대", "어묵"].forEach((name, i) => {
  DB[`bank/checkout/shops/${ME}/products/p${i}`] = { name, price: [3000, 2500, 1500][i], createdAt: ago(i * 10) };
});

const order = (id, name, studentId, requestedPoints, subsidy, minutesLeft, extensionCount = 0) => ({
  id, name, studentId, requestedPoints, transferAmount: requestedPoints - subsidy, subsidyAmount: subsidy, status: "pending",
  createdAt: now - 60000, expiresAt: now + minutesLeft * 60000, extensionCount,
});
const pending = [order("o1", "이서연", "10108", 10000, 27, 1), order("o2", "최지우", "10122", 5000, 19, 0.5, 1)];

export const CALLS = {
  waitAlertSettings: {settings:{enabled:false,extra:[],booths:{}}},
  // 부스 대표·1급 관리자는 배정된 부스를 고를 수 있다(부스 대표는 2학년 3반 떡볶이 하나).
  festivalDesk: ({ action }) => action === "choices"
    ? { booths: ROLE === "admin1" ? [{ id: "tteok-23", name: "2학년 3반 떡볶이" }, { id: "cafe-11", name: "1학년 1반 카페" }] : ROLE === "booth_rep" ? [{ id: "tteok-23", name: "2학년 3반 떡볶이" }] : [] }
    : action === "products" ? { products: [{ name: "떡볶이", price: 3000, description: "1인분" }, { name: "어묵", price: 1000, description: "2꼬치" }] }
    : { rows: [] },
  listPendingTopUpOrdersV2: {
    orders: pending,
    reviews: [{ id: "r1", orderId: "o2", amount: 4981, senderName: "최지우", sourcePackage: "com.kakaobank.channel", reason: "late_notification", receivedAt: now - 20000, order: pending[1] }],
  },
  getStudentCouncilSummary: { merchantReady: true, reservationPaymentCount: 42, reservationPaymentTotal: 168000, studentCouncilBalance: 168000 },
  listActivityLogs: { rows: [] },
  listPaymentRecovery: { rows: [] },
  listPaymentAudit: { rows: [] },
  listProfileChangeRequests: { requests: [{ id: "u3", currentName: "최지우", currentStudentId: "10122", requestedName: "최지유", requestedStudentId: "10122", createdAt: now - 3600000 }] },
  getMyExternalMerchantIntegration: {},
};

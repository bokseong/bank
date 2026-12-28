// 미리보기 모드의 가짜 데이터. 화면을 확인하고 싶은 상황에 맞게 자유롭게 고쳐도 된다.
export class Timestamp {
  constructor(ms) { this.ms = ms; this.seconds = Math.floor(ms / 1000); }
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
  static fromMillis(ms) { return new Timestamp(ms); }
  static fromDate(d) { return new Timestamp(d.getTime()); }
  static now() { return new Timestamp(Date.now()); }
}
import { ROLE } from "./public/role.js";
import { MOCK_BOOTH_SESSION } from "./booth.js";

// 등급은 학생회 먹거리 부스·부스 지도 미리보기와 함께 쓴다(public/role.js).
export { ROLE };
export const ME = "me";

const now = Date.now();
const ago = (minutes) => Timestamp.fromMillis(now - minutes * 60000);

export const DB = {
  "info/site": {
    festivalName: "복성페이",
    announcement: "오늘 축제는 오후 4시까지 운영합니다.",
    systemOpen: true, paymentsEnabled: true, topupEnabled: true, autoTopupEnabled: true, topupTestEnabled: true, refundEnabled: true,
    minPayment: 100, maxPayment: 20000, maxTopupAmount: 50000, qrExpirySeconds: 180, topupOrderExpirySeconds: 180,
    bankAccountLabel: "학생회 운영 계좌", bankAccountNumber: "3333-01-1234567",
  },
  [`users/${ME}`]: {
    name: ROLE === "shop" ? "2학년 3반 떡볶이" : "김도영", studentId: ROLE === "teacher" ? "" : "2317", isTeacher: ROLE === "teacher",
    role: ROLE, status: "active", balance: 12500, createdAt: ago(9000),
    // 축준위와 학생회는 학생회 부스 현장 담당으로 배정된 상태로 보여 준다.
    ...(["support","council"].includes(ROLE) ? { workBooth: "council" } : {}),
    // 부스 대표는 ?mode=booth 를 붙이면 부스 모드로 들어간 상태다(dev-mock/booth.js).
    ...(MOCK_BOOTH_SESSION ? { boothSession: MOCK_BOOTH_SESSION } : {}),
  },
};

const people = [
  ["김민준", "member"], ["이서연", "member"], ["박도윤", "shop"], ["최지우", "member"], ["정하준", "support"], ["강서아", "member"],
  ["1학년 1반 슬러시", "shop"], ["윤지호", "deposit_checker"], ["장예린", "member"], ["임시우", "member"], ["한유나", "member"], ["오태윤", "booth_rep"], ["서지안", "council"],
];
people.forEach(([name, role], i) => {
  DB[`users/u${i}`] = { name, studentId: String(1101 + i * 7), role, status: i === 9 ? "suspended" : "active", balance: (i * 3700) % 20000, createdAt: ago(8000 - i * 300) };
});
DB["users/teacher1"] = { name: "송하늘", studentId: "", role: "teacher", isTeacher: true, status: "active", balance: 5000, createdAt: ago(7000) };

const transactions = [
  { type: "payment", boothName: "2학년 3반 떡볶이", amount: 3000, payerUid: ME, boothUid: "u2" },
  { type: "topup", amount: 10000, uid: ME },
  { type: "payment", boothName: "1학년 1반 슬러시", amount: 1500, payerUid: ME, boothUid: "u6" },
  { type: "reservation_payment", boothName: "학생회 먹거리 부스", amount: 4000, payerUid: ME, boothUid: "u2" },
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
const pending = [order("o1", "이서연", "1108", 10000, 27, 1), order("o2", "최지우", "1122", 5000, 19, 0.5, 1)];

let mockDeadline;
export const CALLS = {
  initialMemberView: () => ({profileId: ME, member: {...DB[`users/${ME}`], uid: ME}, site: {...DB["info/site"]}}),
  extendTopUpOrderV2: () => ({expiresAt: mockDeadline + 2 * 60000}),
  cancelTopUpRequestV2: { state: "cancelled" },
  // 충전 화면에서 고른 금액이 상품권 장수(packageQuantities)로 바뀌어 오는지 미리보기에서 확인한다.
  createTopUpOrderV2: ({ packageQuantities = {}, test = false }) => {
    if (test) return { orderId: "mock-topup-test", test: true, requestedPoints: 1, transferAmount: 1, subsidyAmount: 0, expiresAt: mockDeadline = Date.now() + 3 * 60000,
      bankAccountLabel: "학생회 계좌(미리보기)", bankAccountNumber: "000-0000-0000" };
    const requestedPoints = Object.entries(packageQuantities).reduce((sum, [unit, count]) => sum + Number(unit) * Number(count || 0), 0);
    return { orderId: "mock-topup", requestedPoints, transferAmount: requestedPoints - 1, subsidyAmount: 1, expiresAt: mockDeadline = Date.now() + 3 * 60000,
      bankAccountLabel: "학생회 계좌(미리보기)", bankAccountNumber: "000-0000-0000" };
  },
  listPendingTopUpOrdersV2: {
    orders: pending,
    reviews: [{ id: "r1", orderId: "o2", amount: 4981, sourcePackage: "com.kakaobank.channel", reason: "late_receipt", receivedAt: now - 20000, order: pending[1] }],
  },
  getStudentCouncilSummary: { merchantReady: true, reservationPaymentCount: 42, reservationPaymentTotal: 168000, studentCouncilBalance: 168000 },
  listActivityLogs: { rows: [] },
  listPaymentRecovery: { rows: [] },
  listPaymentAudit: { rows: [] },
  listProfileChangeRequests: { requests: [{ id: "u3", currentName: "최지우", currentStudentId: "1122", requestedName: "최지유", requestedStudentId: "1122", createdAt: now - 3600000 }] },
};

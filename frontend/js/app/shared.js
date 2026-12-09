import { GithubAuthProvider, GoogleAuthProvider } from "firebase/auth";
import { serverTimestamp } from "firebase/firestore";
import { auth } from "../firebase";

export const roles = {
    member: "일반회원",
    teacher: "교사",
    booth_rep: "부스 대표",
    shop: "기존 정산 계정", settlement: "부스 정산 계정",
    admin1: "1급 관리자",
    field_admin: "2급 관리자",
    admin3: "3급 관리자",
    deposit_checker: "입금 확인 담당자",
  },
  types = { payment: "결제", reservation_payment: "예약 결제", external_payment: "외부 사이트 결제", topup: "충전", refund: "환불", cancellation: "결제 취소", adjustment: "포인트 조절" };

export const base = import.meta.env.BASE_URL;

export const googleProvider = new GoogleAuthProvider(),
  githubProvider = new GithubAuthProvider();

import { ROOT_ADMIN_EMAIL } from "../../../functions/bank-roles.js";
export { ROOT_ADMIN_EMAIL };

export const AUTO_TOPUP_PACKAGES = [1000, 5000, 10000, 15000, 20000];

export const TEXT_SCALE_KEY = "bokseong-festival-bank-text-scale";

export const TEXT_SCALES = [
  ["0.9", "작게"],
  ["1", "기본"],
  ["1.1", "크게"],
  ["1.2", "아주 크게"],
];

export function readTextScale() {
  const value = localStorage.getItem(TEXT_SCALE_KEY);
  return TEXT_SCALES.some(([scale]) => scale === value) ? value : "1";
}

export function applyTextScale(value) {
  const scale = TEXT_SCALES.some(([candidate]) => candidate === value) ? value : "1";
  document.documentElement.style.setProperty("--app-font-scale", scale);
  localStorage.setItem(TEXT_SCALE_KEY, scale);
  return scale;
}

export const isRootAdmin = (user) =>
  user?.emailVerified && user.email?.toLowerCase() === ROOT_ADMIN_EMAIL;

export { normalizeRole, paymentRoles, autoTopupRoles, creditOperatorRoles, canCreditRole, isProtectedAccount } from "../../../functions/bank-roles.js";

export const isAdmin1 = (profile) => profile?.role === "admin1";

export const isAdmin2 = (profile) => profile?.role === "admin2" || isAdmin1(profile);

export const isDepositChecker = (profile) => profile?.role === "deposit_checker";

export const defaultConfig = {
  festivalName: "복성고 축제은행",
  announcement: "",
  systemOpen: true,
  paymentsEnabled: true,
  topupEnabled: true,
  refundEnabled: true,
  forcePaymentPassword: false,
  minPayment: 1,
  maxPayment: 1000000,
  maxTopupAmount: 50000,
  autoTopupEnabled: false,
  bankAccountLabel: "학생회 운영 계좌",
  bankAccountNumber: "",
  qrExpirySeconds: 180,
  topupOrderExpirySeconds: 60,
};

export function navigateBackWithAnimation(fallback = `${base}index.html`) {
  const root = document.documentElement;
  if (root.dataset.backNavigationPending === "true") return;
  const navigate = () => {
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.location.assign(fallback);
  };
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    navigate();
    return;
  }
  root.dataset.backNavigationPending = "true";
  root.classList.add("page-leaving");
  window.addEventListener("pageshow", () => {
    delete root.dataset.backNavigationPending;
    root.classList.remove("page-leaving");
  }, { once: true });
  window.setTimeout(navigate, 180);
}

export function askSignupType() {
  const dialog = document.createElement("dialog");
  dialog.className = "signup-type-dialog";
  dialog.setAttribute("aria-labelledby", "signup-type-question");
  dialog.innerHTML = `
    <form method="dialog">
      <h2 id="signup-type-question">선생님이신가요?</h2>
      <button value="teacher">예, 교사입니다</button>
      <button value="student">아니요, 학생입니다</button>
      <button value="cancel" class="secondary">가입 취소</button>
    </form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      const choice = dialog.returnValue;
      dialog.remove();
      resolve(choice === "teacher" || choice === "student" ? choice : null);
    }, {once: true});
    dialog.showModal();
  });
}

export function requestProfileDetails(isTeacher, initialName = "") {
  let savedName = initialName;
  while (true) {
    if (!savedName) {
      const name = window.prompt("이름을 입력하세요.");
      if (name === null) return null;
      savedName = name.trim();
    }
    if (!savedName || savedName.length > 20) {
      alert("이름은 1~20자로 입력해 주세요.");
      savedName = "";
      continue;
    }
    if (isTeacher) return {name: savedName, isTeacher: true};
    const studentId = window.prompt("학번을 숫자로 입력하세요.");
    if (studentId === null) return null;
    const cleanStudentId = studentId.replace(/\D/g, "");
    if (cleanStudentId && cleanStudentId.length <= 10)
      return { name: savedName, studentId: cleanStudentId };
    alert("이름(1~20자)과 학번(숫자 1~10자리)을 확인해 주세요.");
    savedName = "";
  }
}

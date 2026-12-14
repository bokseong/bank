import { GithubAuthProvider, GoogleAuthProvider } from "firebase/auth";
import { serverTimestamp } from "firebase/firestore";
import { auth } from "../firebase";

export const roles = {
    member: "일반회원",
    teacher: "교사",
    booth_rep: "부스 대표",
    shop: "기존 정산 계정", settlement: "부스 정산 계정",
    admin1: "1급 관리자",
    admin2: "2급 관리자",
    admin3: "3급 관리자",
    deposit_checker: "입금 확인 담당자",
  },
  types = { payment: "결제", reservation_payment: "예약 결제", external_payment: "외부 사이트 결제", topup: "충전", topup_correction: "충전 정정", refund: "환불", cancellation: "결제 취소", adjustment: "포인트 조절" };

export const base = import.meta.env.BASE_URL;

export const googleProvider = new GoogleAuthProvider(),
  githubProvider = new GithubAuthProvider();

import { ROOT_ADMIN_EMAIL, normalizeRole } from "../../../functions/bank/bank-roles.js";
export { ROOT_ADMIN_EMAIL, normalizeRole };

export function displayRole(profile) {
  const role = normalizeRole(profile.role);
  return role === "member" && profile.isTeacher === true ? "teacher" : role;
}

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

export { paymentRoles, autoTopupRoles, creditOperatorRoles, canCreditRole, isProtectedAccount } from "../../../functions/bank/bank-roles.js";

export const isAdmin1 = (profile) => profile?.role === "admin1";

export const isAdmin2 = (profile) => normalizeRole(profile?.role) === "admin2" || isAdmin1(profile);

export const isDepositChecker = (profile) => profile?.role === "deposit_checker";

export const defaultConfig = {
  festivalName: "복성페이",
  announcement: "",
  systemOpen: true,
  reservationsEnabled: true,
  paymentsEnabled: true,
  topupEnabled: true,
  refundEnabled: true,
  forcePaymentPassword: false,
  minPayment: 1,
  maxPayment: 1000000,
  maxTopupAmount: 50000,
  autoTopupEnabled: false,
  newTopupsEnabled: true,
  bankAccountLabel: "학생회 운영 계좌",
  bankAccountNumber: "",
  qrExpirySeconds: 180,
  topupOrderExpirySeconds: 180,
};

export function navigateBackWithAnimation(fallback = `${base}index.html`) {
  const root = document.documentElement;
  if (root.dataset.backNavigationPending === "true") return;
  const navigate = () => {
    if (window.navigation?.canGoBack ?? (window.history.length > 1)) {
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
  // Same-document history changes do not fire pageshow.
  const listeners = new AbortController();
  const timer = window.setTimeout(navigate, 180);
  function restorePage() {
    window.clearTimeout(timer);
    listeners.abort();
    delete root.dataset.backNavigationPending;
    root.classList.remove("page-leaving");
  }
  for (const event of ["pageshow", "popstate", "hashchange"]) {
    window.addEventListener(event, restorePage, { signal: listeners.signal });
  }
}

import { navigateBackWithAnimation } from "./shared";

export const adminViews = {
  appreciation: "응모권 관리",
  donationRewards: "기부 응모권 지급 기준",
  donationFund: "기부금 조회",
  banners: "홈 배너 관리", collector: "입금 수집기 등록", settings: "운영 설정", council: "학생회 예약 정산", recovery: "결제 처리 확인",
  accounts: "계정과 등급", booths: "부스 담당자 지정", history: "전체 결제 내역", errors: "오류 문의 조회", audit: "감사 로그", records: "기록 다운로드",
};

export function currentView() {
  const key = typeof window === "undefined" ? "" : window.location.hash.slice(1);
  return adminViews[key] ? key : "";
}

export function navigateBackFromAdmin() {
  if (!currentView()) return navigateBackWithAnimation();
  if (window.history.state?.adminView && window.history.length > 1) {
    window.history.back();
    return;
  }
  // A direct link has no admin menu entry to go back to.
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

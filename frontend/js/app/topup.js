// 포인트 충전은 1,000원 단위로 최대 20,000원까지 고른다.
export const TOPUP_STEP = 1000;
export const TOPUP_MAX = 20000;
export const TOPUP_QUICK_ADDS = [1000, 5000, 10000];
// 서버(createTopUpOrderV2)는 상품권 장수로 신청을 받으므로, 고른 금액을 큰 상품권부터 나눠 보낸다.
// 예: 16,000원 → 10,000원 1장 + 5,000원 1장 + 1,000원 1장
export function topUpPackages(amount) {
  let rest = Math.max(0, Math.floor(Number(amount) || 0));
  const quantities = {};
  for (const unit of [20000, 10000, 5000, 1000]) {
    const count = Math.floor(rest / unit);
    if (count) quantities[unit] = count;
    rest -= unit * count;
  }
  return quantities;
}

// Existing servers return a one-based position. Never guess first place if it is missing.
export function topUpQueueView(data) {
  const ahead = Number.isSafeInteger(data.ahead) && data.ahead >= 0 ? data.ahead :
    Number.isSafeInteger(data.position) && data.position > 0 ? data.position - 1 : null;
  return {
    id: data.queueId, ahead, position: ahead == null ? null : ahead + 1,
    offerUntil: data.offerUntil, requestedPoints: data.requestedPoints,
  };
}

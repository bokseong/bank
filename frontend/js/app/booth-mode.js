// 부스가 지금 무엇을 받는지. 서버의 현장 결제·예약 설정과 휴식 상태를 하나로 묶어 보여 준다.
export const BOOTH_MODES = {
  all: { label: '모두', status: '영업 중', note: '현장 결제와 예약을 모두 받아요.' },
  onsite: { label: '현장만', status: '현장만 받는 중', note: '새 예약을 막아요. 기존 예약은 유지돼요.' },
  book: { label: '예약만', status: '예약만 받는 중', note: '현장 결제를 막아요. 이미 띄운 QR도 결제가 안 돼요.' },
  rest: { label: '휴식', status: '휴식 중', note: '쉬는 동안 새 예약과 현장 결제를 멈춰요.' },
  // 예전 화면에서 둘 다 꺼 둔 부스. 새 화면에서는 고를 수 없다.
  none: { status: '모두 멈춤', note: '현장 결제와 예약이 모두 꺼져 있어요. 받을 방식을 골라 주세요.' },
};
export const receivingMode = (policy) => policy.enabled ? (policy.reservationEnabled === false ? 'onsite' : 'all') : (policy.reservationEnabled === false ? 'none' : 'book');
export const boothMode = (policy, resting) => resting ? 'rest' : receivingMode(policy);

export function extraTimes(values) {
  if (!Array.isArray(values) || !values.every(n=>Number.isSafeInteger(n) && n > 1)) {
    throw new RangeError('추가 알림 시점은 2 이상의 정수로 입력하세요.');
  }
  return [...new Set(values)].sort((a,b)=>b-a);
}

export function preference(settings, boothId) {
  const booth = settings.booths?.[boothId];
  return {enabled: booth?.enabled ?? settings.enabled ?? false, extra: booth?.extra ?? settings.extra ?? []};
}

// 학생회 부스 예약자는 앞에 이만큼의 팀이 남으면 부스로 와서 기다린다(손님 화면·푸시 안내 기준).
export const COUNCIL_ARRIVE_AHEAD = 10;

// 기본 알림(앞 1팀·내 차례) 말고 더 보내는 안내 시점. 학생회 부스는 '와서 기다릴 때',
// 반 부스는 한 번에 여러 팀이 들어가면 그 팀 수만큼 남았을 때.
export function reminderPoint(row) {
  return row.boothId === 'council' ? COUNCIL_ARRIVE_AHEAD : row.batchSize;
}

export function alertThresholds(extra, batchSize) {
  const thresholds = new Set([0, 1, ...extra]);
  if (Number.isSafeInteger(batchSize) && batchSize > 1) thresholds.add(batchSize);
  return [...thresholds];
}

export function dueTimes(ahead, previous, extra, delivered, batchSize) {
  return alertThresholds(extra, batchSize).filter(n=>!delivered.includes(n) && (n === ahead ||
    (Number.isInteger(previous) && previous > n && ahead < n)));
}

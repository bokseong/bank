export function extraTimes(values) {
  if (!Array.isArray(values) || !values.every(n=>Number.isSafeInteger(n) && n > 1)) {
    throw new RangeError('추가 알림 시점은 2 이상의 정수로 입력하세요.');
  }
  return [...new Set(values)].sort((a,b)=>b-a);
}

export function preference(settings, boothId) {
  const booth = settings.booths?.[boothId];
  return {enabled: booth?.enabled ?? settings.enabled ?? true, extra: booth?.extra ?? settings.extra ?? []};
}

// 알림 시점은 사용자가 고르지 않는다. 부스가 정한 '한 번에 입장하는 팀 수'만큼 남았을 때,
// 1팀 남았을 때, 내 차례에 보낸다(학생회처럼 팀 수가 없으면 1팀·내 차례).
export function alertThresholds(batchSize) {
  const thresholds = new Set([0, 1]);
  if (Number.isSafeInteger(batchSize) && batchSize > 1) thresholds.add(batchSize);
  return [...thresholds];
}

export function dueTimes(ahead, previous, delivered, batchSize) {
  return alertThresholds(batchSize).filter(n=>!delivered.includes(n) && (n === ahead ||
    (Number.isInteger(previous) && previous > n && ahead < n)));
}

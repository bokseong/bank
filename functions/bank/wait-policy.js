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

// 내 차례 알림은 부스별 사전 알림과 독립적으로 유지한다.
export function alertThresholds(ahead) {
  return [0, Number.isInteger(ahead) && ahead >= 1 && ahead <= 99 ? ahead : 1];
}

export function dueTimes(ahead, previous, delivered, alertAhead) {
  return alertThresholds(alertAhead).filter(n=>!delivered.includes(n) && (n === ahead ||
    (Number.isInteger(previous) && previous > n && ahead < n)));
}

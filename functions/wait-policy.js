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

export function alertThresholds(extra, batchSize) {
  const thresholds = new Set([0, 1, ...extra]);
  if (Number.isSafeInteger(batchSize) && batchSize > 1) thresholds.add(batchSize);
  return [...thresholds];
}

export function dueTimes(ahead, previous, extra, delivered, batchSize) {
  return alertThresholds(extra, batchSize).filter(n=>!delivered.includes(n) && (n === ahead ||
    (Number.isInteger(previous) && previous > n && ahead < n)));
}

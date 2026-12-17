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

// 모든 부스는 앞에 한 팀 남았을 때와 내 차례에만 대기 알림을 보낸다.
export function alertThresholds() {
  return [0, 1];
}

export function dueTimes(ahead, previous, delivered) {
  return alertThresholds().filter(n=>!delivered.includes(n) && (n === ahead ||
    (Number.isInteger(previous) && previous > n && ahead < n)));
}

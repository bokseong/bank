export function normalizeStudentId(input) {
  const digits = String(input ?? '').replace(/\D/g, '');
  let normalized = digits;
  if (digits.length === 5) normalized = `${digits[0]}${digits[2]}${digits.slice(3)}`;
  if (!/^[1-3][1-8]\d{2}$/.test(normalized)) throw new Error('학번은 학년 1–3, 반 1–8인 4자리 형식이어야 합니다.');
  return normalized;
}

export function normalizeName(input) {
  const value = String(input ?? '').trim().replace(/\s+/g, ' ');
  if (!/^[가-힣A-Za-z][가-힣A-Za-z ]{1,19}$/.test(value)) throw new Error('이름을 2–20자로 입력해 주세요.');
  return value;
}

// The code is deliberately separate from a student ID or name.  Hyphens and
// spaces are accepted only as display separators; the stored representation is
// always 16 uppercase hexadecimal characters (64 bits of entropy).
export function normalizeReservationAccessCode(input) {
  const value = String(input ?? '').trim().replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-F0-9]{16}$/.test(value)) throw new Error('예약 조회 코드를 다시 확인해 주세요.');
  return value;
}

export function csvEscape(value) {
  if (value == null) return '';
  let string = String(value);
  // Spreadsheet programs can interpret cells beginning with these characters
  // as formulas. Preserve the visible value while forcing text interpretation.
  if (/^[\t\r\n ]*[=+\-@]/.test(string)) string = `'${string}`;
  return /[",\r\n]/.test(string) ? `"${string.replace(/"/g, '""')}"` : string;
}

export function csvRows(headers, rows) {
  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

export function koreaDate(timestamp) {
  if (!timestamp) return '';
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  const values = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}


// 접수 중지(부스 전체 'all' 또는 메뉴별). until이 null이면 다시 열 때까지 영구 중지.
export const PAUSE_REASONS = Object.freeze({ sold_out: '재료 소진', break: '쉬는 시간', staff_change: '인원 교체', other: '기타' });

export function pauseLabel(pause) {
  if (!pause) return '';
  return pause.reason === 'other' ? (String(pause.note || '').trim() || PAUSE_REASONS.other) : (PAUSE_REASONS[pause.reason] || '접수 중지');
}

function untilMillis(value) {
  if (value === null || value === undefined) return null;
  if (typeof value.toMillis === 'function') return value.toMillis();
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// 아직 끝나지 않은 중지만 남긴다. { target: { reason, note, until(ms|null) } }
export function activePauses(pauses, nowMs = Date.now()) {
  const result = {};
  for (const [target, pause] of Object.entries(pauses || {})) {
    if (!pause || !PAUSE_REASONS[pause.reason]) continue;
    const until = untilMillis(pause.until);
    if (until !== null && until <= nowMs) continue;
    result[target] = { reason: pause.reason, note: pause.note || '', until };
  }
  return result;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStudentId, normalizeName, normalizeReservationAccessCode, csvEscape, csvRows } from '../../functions/reservation/lib.js';

test('4자리 학번을 그대로 정규화한다', () => {
  assert.equal(normalizeStudentId('2315'), '2315');
});

test('5자리 학번을 4자리로 정규화한다', () => {
  assert.equal(normalizeStudentId('20205'), '2205');
});

test('허용 범위를 벗어난 학년과 반을 거부한다', () => {
  assert.throws(() => normalizeStudentId('4912'));
  assert.throws(() => normalizeStudentId('1901'));
});

test('이름의 앞뒤 공백과 중복 공백을 정리한다', () => {
  assert.equal(normalizeName('  김  복성  '), '김 복성');
});

test('예약 조회 코드는 구분 기호를 정리하고 형식을 제한한다', () => {
  assert.equal(normalizeReservationAccessCode('abcd-0123-ef45-6789'), 'ABCD0123EF456789');
  assert.equal(normalizeReservationAccessCode('ABCD 0123 EF45 6789'), 'ABCD0123EF456789');
  assert.throws(() => normalizeReservationAccessCode('ABCD-0123'));
  assert.throws(() => normalizeReservationAccessCode('ZZZZ-0123-EF45-6789'));
});

test('CSV 특수문자를 Excel 호환 형식으로 이스케이프한다', () => {
  assert.equal(csvEscape('가,나'), '"가,나"');
  assert.equal(csvEscape('"확인"'), '"""확인"""');
  assert.equal(csvRows(['이름', '메모'], [['김복성', '가,나']]), '이름,메모\r\n김복성,"가,나"');
});

test('CSV 수식으로 해석될 수 있는 값은 텍스트로 내보낸다', () => {
  for (const value of ['=1+1', '+1', '-1', '@SUM(A1)', ' \t=1+1']) assert.ok(csvEscape(value).startsWith("'"));
});


test('접수 중지: 끝난 중지는 빼고, 영구 중지는 남긴다', async () => {
  const { activePauses, pauseLabel } = await import('../../functions/reservation/lib.js');
  const now = 1_000_000;
  const result = activePauses({
    all: { reason: 'break', until: now + 60_000 },
    tteokbokki: { reason: 'sold_out', until: null },
    odeng: { reason: 'staff_change', until: now - 1 },
    takoyaki: { reason: 'other', note: '기계 점검', until: { toMillis: () => now + 1 } },
    broken: { reason: 'unknown', until: null }
  }, now);
  assert.deepEqual(Object.keys(result).sort(), ['all', 'takoyaki', 'tteokbokki']);
  assert.equal(result.tteokbokki.until, null);
  assert.equal(pauseLabel(result.takoyaki), '기계 점검');
  assert.equal(pauseLabel(result.all), '쉬는 시간');
  assert.equal(pauseLabel({ reason: 'other', note: ' ' }), '기타');
});

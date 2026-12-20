import test from 'node:test';
import assert from 'node:assert/strict';
import {reservationHours, seoulDateTimeToIso, toDateTimeLocal, watchReservationHours} from '../../frontend/public/reservation/js/shared.js';
import { normalizeStudentId, normalizeName, normalizeReservationAccessCode, csvEscape, csvRows } from '../../functions/reservation/lib.js';

test('4자리 학번을 그대로 정규화한다', () => {
  assert.equal(normalizeStudentId('2315'), '2315');
});

test('5자리 학번과 숫자 이외의 문자를 자동 변환하지 않는다', () => {
  for (const value of ['20205', '220', '22-05', '2205a']) assert.throws(() => normalizeStudentId(value));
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

test('학생회 예약 시각은 한국 시간으로 표시하고, 서버 기준 시작·마감을 구분한다', () => {
  const start=seoulDateTimeToIso('2026-12-29T08:30'), end=seoulDateTimeToIso('2026-12-29T11:00');
  assert.equal(new Date(start).toISOString(),'2026-12-28T23:30:00.000Z');
  assert.equal(toDateTimeLocal(start),'2026-12-29T08:30');
  const hours=(serverNow,acceptingNow)=>reservationHours({reservationStartAt:start,reservationEndAt:end,serverNow,acceptingNow});
  assert.match(hours(Date.parse(start)-1,false),/^접수 전.*08:30/);
  assert.match(hours(Date.parse(start),true),/^접수 중 ·/);
  assert.match(hours(Date.parse(start),false),/^접수 중지/);
  assert.match(hours(Date.parse(end),false),/^접수 마감/);
});

test('예약 화면은 경계 시각과 탭 복귀 때 갱신하고 숨긴 탭은 조회하지 않는다', async t => {
  const events={};
  const addEventListener=(name,callback)=>{events[name]=callback;};
  globalThis.document={hidden:false,addEventListener};
  globalThis.window={addEventListener};
  t.after(()=>{delete globalThis.document;delete globalThis.window;});
  let delay, run, calls=0;
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{run=fn;delay=ms;});
  const settings={serverNow:1000,reservationStartAt:new Date(3000).toISOString(),reservationEndAt:new Date(61000).toISOString()};
  const schedule=watchReservationHours(()=>settings,async()=>{calls++;},()=>true);
  schedule();
  assert.ok(delay>=2000 && delay<2200);
  await run();
  document.hidden=true;
  await events.visibilitychange();
  assert.equal(calls,1);
  document.hidden=false;
  await events.visibilitychange();
  assert.equal(calls,2);
});

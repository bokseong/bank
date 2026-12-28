import { useEffect, useRef, useState } from 'react';
import { BOOTH_MODES, boothMode, receivingMode } from '../app/booth-mode';
import { friendlyError } from '../domain';

// 현재 부스 상태: 모두·현장만·예약만·휴식 중 하나를 고르면 바로 적용된다.
// 학생회 먹거리 부스의 휴식은 예약 운영실에서 관리하므로 canRest를 끈다.
export function BoothStatusCard({ policy, resting, until, canRest, onSave }) {
  const [asking, setAsking] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const mode = boothMode(policy, resting);
  const shown = asking ? 'rest' : mode;
  async function save(next, time) {
    if (busy) return;
    setBusy(true); setMessage('');
    try { await onSave(next, time); setAsking(false); setMinutes(''); }
    catch (error) { setMessage(friendlyError(error)); } finally { setBusy(false); }
  }
  function pick(next) {
    setMessage('');
    if (next === 'rest') setAsking(true);
    else if (next === mode) setAsking(false);
    else void save(next);
  }
  const back = BOOTH_MODES[receivingMode(policy)];
  return (
    <section className="bm-card" aria-busy={busy}>
      <h3 id="bm-state-title">현재 부스 상태</h3>
      <div className="bm-seg" role="group" aria-labelledby="bm-state-title">
        {['all', 'onsite', 'book', ...(canRest ? ['rest'] : [])].map((key) => (
          <button key={key} type="button" className={`plain${shown === key ? ' on' : ''}`} aria-pressed={shown === key} disabled={busy} onClick={() => pick(key)}>{BOOTH_MODES[key].label}</button>
        ))}
      </div>
      <p className="bm-seg__note" role="status">{busy ? '적용하는 중이에요…'
        : asking && !resting ? '쉴 시간을 고르면 휴식이 시작돼요.'
        : resting && until ? `${until}까지 쉬고 '${back.label || back.status}'(으)로 돌아가요.`
        : BOOTH_MODES[mode].note}</p>
      {canRest && shown === 'rest' && (
        <div className="bm-rest">
          <b>{resting ? '휴식 시간 다시 정하기' : '얼마나 쉴까요?'}</b>
          <div className="bm-rest__row">
            {[10, 20, 30, 60].map((n) => <button key={n} type="button" className="plain" disabled={busy} onClick={() => save('rest', n)}>{n}분</button>)}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void save('rest', Number(minutes)); }}>
            <label>직접 입력<input type="number" inputMode="numeric" min="1" max="1440" step="1" required value={minutes} onChange={(e) => setMinutes(e.target.value)} />분</label>
            <button className="plain bm-btn bm-btn--ghost bm-btn--sm" disabled={busy}>휴식 시작</button>
          </form>
        </div>
      )}
      {message && <p className="bm-message" role="alert">{message}</p>}
    </section>
  );
}

// 차례 알림 기준. 여러 번 눌러도 마지막 값만 한 번 저장한다.
export function AlertAhead({ value, onSave }) {
  const [ahead, setAhead] = useState(value);
  const [message, setMessage] = useState('');
  const pending = useRef(null);
  const latest = useRef(onSave);
  latest.current = onSave;
  async function flush() {
    if (!pending.current) return;
    const { timer, next } = pending.current;
    clearTimeout(timer); pending.current = null;
    try { await latest.current(next); if (!pending.current) setMessage('저장했어요.'); }
    catch (error) { if (!pending.current) { setAhead(value); setMessage(friendlyError(error)); } }
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;
  // 저장 전에 접거나 다른 탭으로 가도 고른 값은 저장한다.
  useEffect(() => () => { void flushRef.current(); }, []);
  function change(step) {
    const next = Math.min(99, Math.max(1, ahead + step));
    if (next === ahead) return;
    clearTimeout(pending.current?.timer);
    setAhead(next); setMessage('');
    pending.current = { next, timer: setTimeout(() => flushRef.current(), 700) };
  }
  return (
    <div className="bm-ahead">
      <span>손님 앞에 몇 팀 남으면 알릴지 정해요{message && <small role="status">{message}</small>}</span>
      <span className="bm-ahead__step" role="group" aria-label="차례 알림 기준">
        <button type="button" className="plain" aria-label="한 팀 줄이기" disabled={ahead <= 1} onClick={() => change(-1)}>−</button>
        <output>{ahead}팀</output>
        <button type="button" className="plain" aria-label="한 팀 늘리기" disabled={ahead >= 99} onClick={() => change(1)}>+</button>
      </span>
    </div>
  );
}

export function Fold({ name, value, open, onToggle, id, children }) {
  return (
    <div className="bm-fold" id={id}>
      <button type="button" className="plain bm-fold__head" aria-expanded={open} onClick={onToggle}>
        <b>{name}</b><span>{value}</span>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && <div className="bm-fold__body">{children}</div>}
    </div>
  );
}

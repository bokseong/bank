import { httpsCallable } from "firebase/functions";
import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import { functions } from "../firebase";

const WINDOW_SECONDS = 30;

function BingoSpots() {
  const [booths,setBooths]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function load(id,spot) {
    setBusy(true); setError('');
    try {
      const manage=httpsCallable(functions,'setBingoOfficer');
      if (id) await manage({action:'assignSpot',id,spot});
      const {data}=await manage({action:'listSpots'});
      setBooths(data.booths);
    } catch (e) { setError(e.message || '빙고 칸을 불러오지 못했어요.'); }
    finally { setBusy(false); }
  }
  return <section className="bingo-panel"><h3>부스별 빙고 칸</h3>
    <button type="button" disabled={busy} onClick={()=>load()}>부스 목록 불러오기</button>
    {booths?.length===0 && <p>등록된 부스가 없습니다.</p>}
    {booths?.map(b=><label key={b.id}>{b.name}<select disabled={busy} value={b.spot} onChange={e=>load(b.id,e.target.value)}>
      <option value="">지정 안 함</option><option value="donation">기부 부스</option><option value="photo">학생회 포토부스</option><option value="keyring">새해소원 부적 키링</option>
    </select></label>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
function Entrants() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    httpsCallable(functions, "listBingoEntrants")().then(({ data: next }) => setData(next)).catch((e) => setError(e.message));
  };
  return (
    <div className="bingo-panel bingo-entrants">
      <h3>🎟️ 응모 명단</h3>
      {!data && <button type="button" className="secondary" onClick={load}>명단 불러오기</button>}
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p className="bingo-entrants-sum">응모 {data.rows.length}명 · 응모권 {data.totalTickets}장 · 9칸 완성 {data.completeCount}명</p>
          <ol>
            {data.rows.map((row) => (
              <li key={row.uid}><span>{row.studentId} {row.name}</span><b>{row.tickets}장{row.complete ? " · 9칸" : ""}</b></li>
            ))}
          </ol>
          <button type="button" className="secondary" onClick={load}>새로고침</button>
        </>
      )}
    </div>
  );
}

export function BingoOfficer({ config }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [left, setLeft] = useState(WINDOW_SECONDS);
  const [team, setTeam] = useState("");
  const offset = useRef(0);

  const apply = useCallback((data) => {
    if (data.serverNow) offset.current = data.serverNow - Date.now();
    setState(data);
    setTeam((current) => current || data.team || "");
  }, []);
  const refresh = useCallback(() => httpsCallable(functions, "getBingoOfficerQr")().then(({ data }) => apply(data)).catch((e) => setError(e.message || "QR을 불러오지 못했어요.")), [apply]);
  useEffect(() => { refresh(); }, [refresh]);

  // 남은 시간을 세다가 QR이 바뀌는 순간 새 QR을 받아 온다.
  useEffect(() => {
    if (!state?.active || !state.expiresAt) return undefined;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((state.expiresAt - (Date.now() + offset.current)) / 1000));
      setLeft(seconds);
      if (seconds <= 0) refresh();
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [state?.active, state?.expiresAt, refresh]);

  const save = async (patch) => {
    setSaving(true);
    setError("");
    try {
      const { data } = await httpsCallable(functions, "setBingoOfficer")({ character: state.character || "rudolph", team, active: state.active, ...patch });
      apply(data);
    } catch (e) {
      setError(e.message || "저장하지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  if (!state) return error ? <p className="error">{error}</p> : <div className="loading-inline">불러오는 중…</div>;
  const characters = state.characters || {};
  const current = characters[state.character];
  return (
    <section className="bingo-officer">
      <span className="bingo-chip">{current ? `${current.emoji} ${current.name}` : "캐릭터를 골라 주세요"}</span>
      <h2>{state.active ? "활동 중" : "쉬는 중"}</h2>
      <p className="bingo-officer-sub">{state.active ? "학생이 이 화면의 QR을 찍게 해 주세요" : "아래에서 활동을 켜면 QR이 나타나요"}</p>
      <div className={`bingo-qr${state.active && state.token ? "" : " off"}`}>
        {state.active && state.token ? (
          <>
            <QRCodeSVG value={state.token} size={204} level="H" title="학생회 빙고 QR" />
            <span className="bingo-qr-center" aria-hidden="true">{current?.emoji}</span>
          </>
        ) : <span className="bingo-qr-off">QR 꺼짐</span>}
      </div>
      {state.active && state.token && (
        <div className="bingo-timer" aria-live="off">
          <div className="bingo-timer-bar"><i style={{ width: `${(left / WINDOW_SECONDS) * 100}%` }} /></div>
          <span><b>{left}</b>초 후 새 QR로 바뀌어요</span>
        </div>
      )}
      <label className="bingo-switch">
        <span><strong>활동 중</strong><small>쉬는 시간엔 꺼 주세요. QR이 사라져요</small></span>
        <input type="checkbox" role="switch" checked={state.active} disabled={saving || !state.character} onChange={(event) => save({ active: event.target.checked })} />
      </label>
      <div className="bingo-stat">
        <div><span>나를 만난 학생</span><strong>{state.meetCount}명</strong></div>
        <div><span>최근 30분</span><strong>{state.recentCount}명</strong></div>
      </div>
      <div className="bingo-panel bingo-setup">
        <h3>내 캐릭터</h3>
        <div className="bingo-characters" role="radiogroup" aria-label="캐릭터">
          {Object.entries(characters).map(([key, item]) => (
            <button type="button" role="radio" aria-checked={state.character === key} key={key} className={`plain${state.character === key ? " selected" : ""}`} disabled={saving} onClick={() => save({ character: key })}>
              <span aria-hidden="true">{item.emoji}</span>{item.name}{item.rare ? " ★" : ""}
            </button>
          ))}
        </div>
        <label>소속 (선택)
          <input value={team} maxLength={20} placeholder="예: 학생회 기획부" onChange={(event) => setTeam(event.target.value)} onBlur={() => state.character && team !== (state.team || "") && save({})} />
        </label>
        <small>캐릭터를 바꾸거나 활동을 끄면 예전 QR은 바로 못 쓰게 돼요.</small>
      </div>
      {error && <p className="error">{error}</p>}
      <button type="button" disabled={saving} onClick={async () => {
        setSaving(true);
        try {
          await httpsCallable(functions, 'saveOperationalConfig', {limitedUseAppCheckTokens:true})({bingoEnabled:config.bingoEnabled === false});
        } catch (e) { setError(e.message || '행사 상태를 변경하지 못했어요.'); }
        finally { setSaving(false); }
      }}>{config.bingoEnabled === false ? '학생회를 찾아라 시작' : '학생회를 찾아라 중지'}</button>
      <BingoSpots />
      <Entrants />
    </section>
  );
}

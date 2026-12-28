import { doc, onSnapshot } from "firebase/firestore";
import {httpsCallable} from '../app/deviceCall';
import { ChevronRight, QrCode, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BINGO_PRIZES, cellsFromBoard, isBingoToken, lineIndexes, rewardRows, stampText } from "../app/bingo";
import { base } from "../app/shared";
import { Scanner } from "../components/Scanner";
import { functions } from "../firebase";
import { db } from "../firestoreClient";

const parseBingoQr = (text) => {
  if (!isBingoToken(text)) throw new Error("학생회 임원 QR이 아니에요.");
  return String(text).trim();
};

// 받침이 있으면 "을", 없으면 "를".
const objectParticle = (word) => {
  const code = String(word).charCodeAt(String(word).length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 ? "을" : "를";
};

function MiniBoard({ cells }) {
  const lit = lineIndexes(cells);
  return (
    <span className="bingo-mini" aria-hidden="true">
      {Array.from({ length: 9 }, (_, index) => (
        <i key={index} className={lit.has(index) ? "line" : cells[index]?.done ? "on" : ""} />
      ))}
    </span>
  );
}

// 홈 화면 잔액 카드 아래의 빙고 카드. 판 문서를 실시간으로 읽는다(본인 문서 하나).
export function BingoCard({ uid }) {
  const [board, setBoard] = useState(undefined);
  useEffect(() => onSnapshot(doc(db, "bingo", "state", "boards", uid), (snap) => setBoard(snap.exists() ? snap.data() : null), () => setBoard(null)), [uid]);
  const cells = cellsFromBoard(board);
  const doneCount = cells.filter((cell) => cell.done).length;
  return (
    <a className="bingo-card" href={`${base}bingo.html`}>
      <span className="bingo-card-tag">축제 이벤트</span>
      <MiniBoard cells={cells} />
      <span className="bingo-card-text">
        <strong>학생회를 찾아라 빙고</strong>
        <small>{board ? `${doneCount} / 9칸 · 빙고 ${board.lines || 0}줄 · 응모권 ${board.tickets || 0}장` : "눌러서 나의 빙고판을 받아 보세요"}</small>
      </span>
      <ChevronRight className="bingo-card-go" aria-hidden="true" />
    </a>
  );
}

const CONFETTI = [
  ["8%", "12%", "var(--color-accent)", 20], ["22%", "4%", "var(--color-primary)", -30], ["78%", "8%", "var(--tile-red)", 40],
  ["90%", "22%", "var(--tile-green)", -15], ["12%", "30%", "var(--tile-red)", 60], ["84%", "40%", "var(--color-accent)", 10],
];

function MeetModal({ result, onClose }) {
  const next = result.board?.next;
  return (
    <div className="bingo-dim" role="dialog" aria-modal="true" aria-label="학생회 QR 결과" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="bingo-meet">
        {result.ok && <div className="bingo-confetti" aria-hidden="true">{CONFETTI.map(([left, top, color, turn], i) => <i key={i} style={{ left, top, background: color, transform: `rotate(${turn}deg)` }} />)}</div>}
        <div className="bingo-meet-big" aria-hidden="true">{result.ok ? result.emoji : "⏱️"}</div>
        {result.ok ? (
          <>
            <h2>{result.characterName}{objectParticle(result.characterName)} 만났어요!</h2>
            <p>{result.alreadyDone ? "이미 도장을 찍은 칸이에요" : "빙고판에 도장을 찍었어요"}</p>
            <span className="bingo-meet-who">{result.team ? `${result.team} · ` : ""}{result.characterName}</span>
            {result.board?.complete ? <div className="bingo-meet-progress">🎉 9칸을 모두 채웠어요!</div>
              : next && <div className="bingo-meet-progress">🎯 빙고까지 {next.remaining}칸! 남은 건 <u>{next.labels.join(", ")}</u></div>}
          </>
        ) : (
          <>
            <h2>도장을 못 찍었어요</h2>
            <p>{result.message}</p>
          </>
        )}
        <button type="button" className="bingo-primary" onClick={onClose}>빙고판 보기</button>
        <button type="button" className="bingo-ghost plain" onClick={onClose}>닫기</button>
      </div>
    </div>
  );
}

// 칸 채우는 방법. 누르면 창으로 열리고 X(또는 창 바깥)를 누르면 빙고판으로 돌아간다.
function BingoHelp() {
  const dialog = useRef(null);
  const close = () => dialog.current.close();
  return (
    <>
      <button type="button" className="plain bingo-help-open" aria-haspopup="dialog" onClick={() => dialog.current.showModal()}>
        <span aria-hidden="true">💡</span>
        <span>빙고 칸은 어떻게 채우나요?</span>
        <ChevronRight aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="bingo-help" aria-labelledby="bingo-help-title" onClick={(event) => event.target === event.currentTarget && close()}>
        <div className="bingo-help-body">
          <div className="bingo-help-head">
            <h2 id="bingo-help-title">빙고 칸 채우는 방법</h2>
            <button type="button" className="plain bingo-help-close" aria-label="닫기" onClick={close}><X aria-hidden="true" /></button>
          </div>
          <h3>학생회 칸</h3>
          <p>학생회 임원은 모자·머리띠·망토를 하고 축제 곳곳에 있어요. 마주치면 임원 폰에 뜬 QR을 찍어 주세요.</p>
          <h3>결제 칸</h3>
          <p>칸에 적힌 부스(아무 부스 또는 반 먹거리 부스)에서 결제하면 채워져요. 포토부스·부적 키링·기부 칸은 그 부스에서 결제하면 채워져요.</p>
          <h3>학생회 먹거리 부스 칸</h3>
          <p>학생회 먹거리 부스에서 음식을 받으면 채워져요.</p>
          <h3>주의할 점</h3>
          <p>0원 결제는 칸을 채우지 않아요. 환불하면 그 칸은 다시 비워져요.</p>
        </div>
      </dialog>
    </>
  );
}

export function Bingo({ profile }) {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState(null);
  const claimed = useRef(false);

  const claim = async (token) => {
    setScanning(false);
    try {
      const { data } = await httpsCallable(functions, "claimBingoOfficer")({ token });
      setResult({ ok: true, ...data });
      if (data.board) setBoard(data.board);
    } catch (e) {
      setResult({ ok: false, message: e.message || "QR을 확인하지 못했어요." });
    }
  };

  useEffect(() => {
    let live = true;
    httpsCallable(functions, "getBingoBoard")().then(({ data }) => { if (live) setBoard(data.board); }).catch((e) => live && setError(e.message || "빙고판을 불러오지 못했어요."));
    // 홈 화면 QR 버튼으로 임원 QR을 찍으면 ?claim=으로 넘어온다.
    const token = new URLSearchParams(location.search).get("claim");
    if (token && !claimed.current) {
      claimed.current = true;
      history.replaceState(null, "", location.pathname);
      claim(token);
    }
    // 결제·수령으로 자동 체크된 칸은 판 문서에서 바로 받아 온다.
    const stop = onSnapshot(doc(db, "bingo", "state", "boards", profile.id), (snap) => {
      if (live && snap.exists()) setBoard((current) => ({ ...(current || {}), ...snap.data(), cells: cellsFromBoard(snap.data()) }));
    }, () => {});
    return () => { live = false; stop(); };
  }, [profile.id]);

  if (error) return <p className="error">{error}</p>;
  if (!board) return <div className="loading-inline">빙고판을 준비하는 중…</div>;
  const cells = cellsFromBoard(board);
  const lit = lineIndexes(cells);
  const doneCount = cells.filter((cell) => cell.done).length;
  const lines = board.lines || 0;
  return (
    <section className="bingo-page">
      <div className="bingo-head">
        <div>
          <h2>나의 빙고판</h2>
          <p>축제를 즐기다 보면 저절로 채워져요</p>
        </div>
        <div className="bingo-ticket"><small>응모권</small><strong>{board.tickets || 0}</strong></div>
      </div>
      <ol className="bingo-grid" aria-label={`빙고판, ${doneCount}칸 채움`}>
        {cells.map((cell, index) => (
          <li key={cell.id} className={`bingo-cell kind-${cell.kind}${cell.done ? " done" : ""}${lit.has(index) ? " in-line" : ""}`}>
            <span className="bingo-kind">{cell.kindLabel}</span>
            <span className="bingo-emo" aria-hidden="true">{cell.emoji}</span>
            <span className="bingo-name">{cell.label}</span>
            {cell.done && <span className="bingo-stamp">{stampText(cell)}</span>}
          </li>
        ))}
      </ol>
      <div className="bingo-legend">
        <span><i className="legend-council" />학생회</span>
        <span><i className="legend-rare" />레어</span>
        <span><i className="legend-line" />완성된 줄</span>
        <span><i className="legend-done" />채운 칸</span>
      </div>
      <div className="bingo-panel">
        <h3>🎁 보상</h3>
        {rewardRows(lines, doneCount).map((row) => (
          <div className="bingo-reward" key={row.label}>
            <span>{row.label}</span>
            <span><b>{row.reward}</b> · {row.ok ? <span className="ok">받음</span> : <span className="no">{row.left}</span>}</span>
          </div>
        ))}
      </div>
      <div className="bingo-panel">
        <h3>추첨 상품</h3>
        {BINGO_PRIZES.map((prize) => (
          <div className="bingo-reward" key={prize.name}><span>{prize.name}</span><b className="bingo-prize-count">{prize.count}개</b></div>
        ))}
      </div>
      <BingoHelp />
      <button type="button" className="bingo-scan" onClick={() => setScanning(true)}><QrCode aria-hidden="true" />학생회 QR 찍기</button>
      <p className="bingo-foot">추첨은 점심시간에 1층 가온 중앙정원에서 해요</p>
      {scanning && (
        <div className="qr-modal" role="dialog" aria-modal="true" aria-label="학생회 QR 스캔" onClick={(event) => event.target === event.currentTarget && setScanning(false)}>
          <Scanner title="학생회 QR 찍기" parse={parseBingoQr} onClose={() => setScanning(false)} onRead={claim} />
        </div>
      )}
      {result && <MeetModal result={result} onClose={() => setResult(null)} />}
    </section>
  );
}

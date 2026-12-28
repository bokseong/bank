import { councilStaffRoles } from '../app/shared';
import { ReservationDetails } from "../components/ReservationDetails";
import { BoothBanner } from "../components/BannerManager";
import "../../css/booth-manager.css";
import { BoothSearch, LocationSearch, locationOptions, boothLabel } from "../components/BoothSearch";
import {useQueueRefresh} from '../app/useQueueRefresh';
import { withProgress } from "../../public/action-progress.js";
import { useActionProgress } from "../app/useActionProgress";
import {refundDeadline,refundWindow} from "../app/refund-window";
import {serverTime,useServerTimer} from "../app/serverTime";
// 부스 관리: 부스 선택 → 부스 카드(상태·휴식) → 탭(판매·예약·부스 정보·매출).
// 누가 무엇을 하는지:
// - 관리자(admin1): 모든 부스와 학생회 먹거리 부스. 새 부스 등록, 위치·지도 공개도 여기서 한다.
//   부스 대표처럼 한 부스의 부스 모드로 들어가 쓸 수도 있다.
// - 부스 관리자(booth_rep): 배정된 부스만. '부스 모드'(비밀번호 재로그인)로 들어가야 관리할 수 있다.
// - 축준위: 먹거리·사진·키링 부스 운영과 개별 부스 설정.
// 서버(functions/bank/festival-desk.js, saveFestivalBooth)가 같은 규칙으로 다시 확인한다.
import { useEffect, useRef, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup } from 'firebase/auth';
import {httpsCallable} from '../app/deviceCall';
import { checkPassword } from '../../public/password-defense.js';
import { QRCodeSVG } from 'qrcode.react';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, functions } from "../firebase";
import { db } from "../firestoreClient";
import { base, googleProvider, githubProvider } from '../app/shared';
import { friendlyError } from '../domain';
import { makePaymentUrl } from '../qr';
import OptionSheet from '../components/OptionSheet.jsx';
import { hasOptions, lineKey, lineName, linePrice, startsFrom } from '../app/menu-options.js';

const call = async (name, data, options) => (await httpsCallable(functions, name, options)(data)).data;
const desk = (action, data = {}) => call('festivalDesk', { action, ...data });
// 서버 BINGO_SPOTS(functions/bank/bingo-board.js)와 같은 값.
const BINGO_SPOT_OPTIONS = [['donation', '기부 부스'], ['photo', '학생회 포토부스'], ['keyring', '새해소원 부적 키링']];
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const COUNCIL = { id: 'council', name: '학생회 먹거리 부스', floor: 1, roomId: 'training', category: '학생회' };
const QR_SECONDS = 180;
const statusText = { waiting: '대기', called: '호출', held: '보류', preparing: '준비 중', ready: '준비 완료', picked_up: '수령 완료', no_show: '미수령', cancelled: '취소' };
const isResting = (b) => !!b && (b.breakActive === true || Number(b.breakUntil) > Date.now());

async function loadProducts(boothId) {
  if (boothId !== 'council') return (await desk('products', { boothId })).products || [];
  const data = await call('getPublicSettings');
  return (data.menus || []).map((menu) => ({ ...menu, soldOut: !!(menu.paused || data.pause) }));
}

// 이 계정이 고를 수 있는 부스 목록과(관리 권한이 있으면) 부스 상세.
async function loadBooths(profile) {
  const { role, boothSession } = profile;
  if (role === 'admin1' || councilStaffRoles.includes(role) || (role === 'booth_rep' && boothSession)) {
    const data = await call('listManagedFestivalBooths', {includeArchived:role === 'admin1' && !boothSession});
    const booths = data.booths || [];
    // 관리자가 부스 모드로 들어가면 그 부스 하나만 부스 관리자처럼 다룬다.
    if (role === 'admin1' && boothSession) return { admin: false, categories: data.categories || [], booths: booths.filter((b) => b.id === boothSession.boothId) };
    return { admin: !!data.admin, categories: data.categories || [], booths: councilStaffRoles.includes(role) ? [COUNCIL,...booths] : role === 'admin1' ? [...booths,COUNCIL] : booths };
  }
  if (role === 'booth_rep') return { admin: false, categories: [], booths: (await desk('choices')).booths || [] };
  return { admin: false, categories: [], booths: [] };
}

function useRooms() {
  const [rooms, setRooms] = useState([]);
  useEffect(() => {
    let current = true;
    fetch(base + 'festival/maps/rooms.json').then((r) => (r.ok ? r.json() : [])).then((list) => { if (current) setRooms(list); }).catch(() => {});
    return () => { current = false; };
  }, []);
  return rooms;
}
const roomName = (rooms, b) => rooms.find((r) => r.id === b?.roomId && r.floor === b?.floor)?.name || (b?.id === 'council' ? '연수실' : b?.roomId || '');

export function BoothManager({ profile }) {
  const { role } = profile;
  const session = profile.boothSession || null;
  const rooms = useRooms();
  const [data, setData] = useState(null);
  const [boothId, setBoothId] = useState('');
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);
  useActionProgress(!data && !message, "부스 정보를 불러오고 있어요");
  useEffect(() => {
    let current = true;
    loadBooths(profile).then((result) => {
      if (!current) return;
      setData(result);
      setBoothId((previous) => {
        const requested=new URLSearchParams(location.search).get('booth');
        const ids = result.booths.filter(b => !b.archived || b.id === previous || b.id === requested).map(b => b.id);
        const wanted = [previous, session?.boothId, requested==='council-food'?'council':requested, profile.workBooth];
        return wanted.find((id) => id && ids.includes(id)) || ids[0] || '';
      });
    }).catch((error) => { if (current) setMessage(friendlyError(error)); });
    return () => { current = false; };
  }, [profile.id, role, session?.boothId, profile.workBooth, revision]);
  function refreshBooths(createdId, saved) {
    if (createdId) {
      setCreating(false);
      setBoothId(createdId);
    } else if (saved) {
      // 목록을 다시 읽기 전에 다른 부스로 이동해도 방금 저장한 양식을 사용한다.
      setData((prev) => ({ ...prev, booths: prev.booths.map((b) => b.id === saved.id ? { ...b, ...saved } : b) }));
    }
    setRevision((n) => n + 1);
  }

  if (!data) return <section className="bm"><h1 className="bm-title">부스 관리</h1><p className="bm-note" role="status">{message || '부스 정보를 불러오는 중이에요…'}</p></section>;
  const booth = creating ? { name: '', products: [], category: data.categories[0] || '기타', visible: false } : data.booths.find((b) => b.id === boothId);
  const council = boothId === 'council' && !creating;
  const scope = role === 'admin1' ? 'admin'
    : role === 'booth_rep' ? (session?.boothId === boothId ? 'manager' : 'locked')
    : councilStaffRoles.includes(role) ? (council ? 'worker' : booth?.donationQrEligible ? 'donation' : ['council-photo','council-keyring'].includes(boothId) ? 'manager' : null) : null;
  const active = data.booths.filter(b => !b.archived);
  const archived = data.booths.filter(b => b.archived);
  const canPick = !session && active.length > 1;
  return (
    <section className="bm">
      <h1 className="bm-title">부스 관리</h1>
      {session && <a className="bm-chip" href={`${base}festival/?view=list`}>예약하기</a>}
      {data.booths.length === 0 && !creating && <p className="bm-note">관리할 부스가 없어요. 관리자에게 부스 배정을 요청하세요.</p>}
      {(data.booths.length > 0 || data.admin) && (
        <BoothPicker booths={active} value={creating ? '' : boothId} canPick={canPick} admin={data.admin} creating={creating}
          onPick={(id) => { setCreating(false); setBoothId(id); setMessage(''); }} onCreate={() => { setCreating(true); setMessage(''); }} onCancel={() => { setCreating(false); setMessage(''); }} />
      )}
      {data.admin && !creating && archived.length > 0 && <details className="bm-card" open={booth?.archived || undefined}>
        <summary>운영 종료 부스 · 기존 예약 및 매출·환불 관리 ({archived.length})</summary>
        <BoothSearch booths={archived} value={boothId} onPick={setBoothId} />
      </details>}
      {data.admin && !creating && <DeleteBooth booths={active} refresh={() => setRevision(n => n + 1)} onDeleted={(id, kept) => {
        setData(prev => ({...prev, booths: prev.booths.filter(b => b.id !== id)}));
        if (boothId === id) setBoothId('council');
        setMessage(kept ? id + ' 운영을 종료했습니다. 기존 예약·매출·환불은 운영 종료 부스에서 관리하세요.' : id + ' 부스를 삭제하고 담당자 연결을 해제했습니다.');
        setRevision(n => n + 1);
      }} />}
      {message && <p className="bm-message" role="status">{message}</p>}
      {booth && scope === 'locked' && <EnterBoothMode boothId={boothId} boothName={booth.name} />}
      {booth?.donationQrEligible && !creating &&
        <a className="bm-chip" href={base+'donation-qr.html?booth='+encodeURIComponent(boothId)}>현장 기부 QR</a>}
      {booth && scope && scope !== 'locked' && (
        <BoothWorkspace key={(creating ? 'new' : boothId) + scope + !!booth.archived} booth={creating ? booth : { ...booth, id: boothId }} council={council} creating={creating}
          scope={scope} rooms={rooms} categories={data.categories} admin={data.admin} councilAdmin={councilStaffRoles.includes(role)}
          onChanged={refreshBooths} />
      )}
      {booth && role === 'admin1' && !session && !creating && !council && <AdminBoothMode key={boothId} boothId={boothId} boothName={booth.name} />}
      {session && <LeaveBoothMode />}
    </section>
  );
}

function DeleteBooth({booths, onDeleted, refresh}) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const options = booths.filter(b => !/^council(?:-|$)/.test(b.id));
  const selected = options.find(b => b.id === id);
  async function remove(archive) {
    if (!selected || busy) return;
    setBusy(true);
    setError('');
    try {
      const latest = await call('listManagedFestivalBooths');
      const current = latest.booths?.find(b => b.id === id);
      if (!current) {
        refresh();
        setId('');
        setError('이미 삭제되었거나 운영 종료된 부스입니다.');
        return;
      }
      if (!archive && (current.lastNumber || current.legacyMerchantUids?.length)) {
        setError('티켓 이력 또는 기존 정산 연결이 있습니다. 운영 종료 · 기록 보존을 선택하세요.');
        return;
      }
      const notice = archive
        ? '신규 결제와 예약을 중단하고 담당자 연결을 해제합니다. 기존 예약·정산·환불 기록은 보존하며 이 ID는 재사용할 수 없습니다. 운영을 종료할까요?'
        : '부스를 삭제하고 담당자 연결을 해제할까요? 삭제 후 되돌릴 수 없습니다.';
      const changed = current.deleteVersion !== selected.deleteVersion;
      if (changed) refresh();
      const title = (changed ? '부스 정보가 변경되어 최신 정보를 불러왔습니다.\n' : '') + boothLabel(current);
      if (!window.confirm(title + '\n' + notice)) return;
      await call('saveFestivalBooth', {action:archive ? 'archive' : 'delete', id, version:current.deleteVersion}, {limitedUseAppCheckTokens:true});
      setId('');
      onDeleted(id,archive);
    } catch (err) {
      if (err.details?.reason === 'booth_changed' || err.code === 'functions/not-found') refresh();
      setError(friendlyError(err));
    }
    finally { setBusy(false); }
  }
  return <details className="bm-card">
    <summary>부스 삭제 · 운영 종료</summary>
    <p className="bm-sub">거래·확정 예약이 없는 부스만 삭제할 수 있습니다. 기록을 보존하려면 운영 종료를 선택하세요.</p>
    <BoothSearch booths={options} value={id} disabled={busy} onPick={setId} onEdit={() => { setId(''); setError(''); }} />
    <button type="button" className="plain bm-btn bm-btn--danger" disabled={!selected || busy} onClick={() => remove(false)}>선택한 부스 삭제</button>
    <button type="button" className="plain bm-btn bm-btn--soft" disabled={!selected || busy} onClick={() => remove(true)}>운영 종료 · 기록 보존</button>
    {busy && <p role="status">최신 부스 정보를 확인하고 처리하고 있습니다.</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

function BoothPicker({ booths, value, canPick, admin, creating, onPick, onCreate, onCancel }) {
  const current = booths.find((b) => b.id === value);
  return (
    <div className="bm-picker">
      {admin && booths.length > 0 ? <BoothSearch booths={booths} value={value} onPick={onPick} /> :
      <label className="bm-picker__label">
        <small>관리할 부스</small>
        {canPick ? (
          <select value={creating ? '__new' : value} onChange={(e) => (e.target.value === '__new' ? onCreate() : onPick(e.target.value))}>
            {creating && <option value="__new">새 부스 등록 중</option>}
            {booths.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        ) : <strong>{creating ? '새 부스 등록' : current?.name || '부스'}</strong>}
      </label>}
      {admin && !creating && <button type="button" className="plain bm-btn bm-btn--soft" onClick={onCreate}>+ 새 부스</button>}
      {creating && <button type="button" className="plain bm-btn bm-btn--ghost" onClick={onCancel}>등록 취소</button>}
    </div>
  );
}

// 부스 관리자가 배정된 부스를 관리하려면 본인 인증(재로그인) 뒤 '부스 모드'로 들어간다.
function EnterBoothMode({ boothId, boothName, optional = false }) {
  const [challenge, setChallenge] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const entering = useRef(false);
  const provider = auth.currentUser?.providerData[0]?.providerId;
  useEffect(() => {
    let current = true, readyTimer, refreshTimer;
    setChallenge(''); setFailed(false);
    desk('challenge', { boothId }).then(() => {
      if (!current) return;
      // Firebase auth_time은 초 단위라, 다음 로그인이 확실히 더 늦도록 1초 기다린다.
      readyTimer = setTimeout(() => setChallenge(boothId), 1000);
      refreshTimer = setTimeout(() => { if (!entering.current) setAttempt((n) => n + 1); }, 240000);
    }).catch((error) => { if (current) { setFailed(true); setMessage(friendlyError(error)); } });
    return () => { current = false; clearTimeout(readyTimer); clearTimeout(refreshTimer); };
  }, [boothId, attempt]);
  async function enter() {
    if (entering.current || challenge !== boothId) return;
    entering.current = true; setBusy(true); setMessage('');
    try {
      const user = auth.currentUser;
      if (provider === 'password') {
        await checkPassword(functions, httpsCallable, user.email, password);
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      }
      else if (provider === 'google.com' || provider === 'github.com') await reauthenticateWithPopup(user, provider === 'google.com' ? googleProvider : githubProvider);
      else throw new Error('이 계정의 로그인 방식은 재인증을 지원하지 않습니다.');
      await user.getIdToken(true);
      await desk('enter', { boothId });
      location.assign(base + 'booth-management.html');
    } catch (error) {
      setMessage(friendlyError(error)); setChallenge(''); setAttempt((n) => n + 1);
    } finally { setPassword(''); setBusy(false); entering.current = false; }
  }
  return (
    <div className="bm-card bm-enter">
      <h2>부스 모드로 들어가기</h2>
      <p className="bm-sub">
        {optional ? '관리자는 일반 모드에서도 모든 부스를 관리할 수 있어요. 부스 전용 화면으로 전환하려면 다시 인증하세요.'
          : <><b>{boothName}</b>을(를) 관리하려면 본인 인증을 한 번 더 해요.</>}
        {' '}부스 모드에서는 결제·충전 같은 개인 기능이 잠겨요.
      </p>
      {provider === 'password' && <label className="bm-field">비밀번호<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
      {failed
        ? <button type="button" className="plain bm-btn bm-btn--primary bm-btn--block" onClick={() => { setMessage(''); setAttempt((n) => n + 1); }}>인증 준비 다시 시도</button>
        : <button type="button" className="plain bm-btn bm-btn--primary bm-btn--block" disabled={busy || challenge !== boothId || (provider === 'password' && !password)} onClick={enter}>
            {busy ? '본인 인증 중…' : challenge === boothId ? '부스 모드로 들어가기' : '인증 준비 중…'}
          </button>}
      {message && <p className="bm-message" role="status">{message}</p>}
    </div>
  );
}

// 관리자는 관리 화면에서 바로 부스를 다룰 수 있지만, 부스 대표처럼 부스 모드로 바꿔 쓸 수도 있다.
function AdminBoothMode({ boothId, boothName }) {
  const [open, setOpen] = useState(false);
  if (open) return <EnterBoothMode boothId={boothId} boothName={boothName} optional />;
  return <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--block bm-leave" onClick={() => setOpen(true)}>부스 전용 화면으로 전환 (선택)</button>;
}

function LeaveBoothMode() {
  const [busy, setBusy] = useState(false);
  return <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--block bm-leave" disabled={busy}
    onClick={async () => { setBusy(true); try { await desk('leave'); } finally { location.assign(base + 'index.html'); } }}>부스 모드 나가기 (일반 모드로)</button>;
}

function BoothWorkspace({ booth, council, creating, scope, rooms, categories, admin, councilAdmin, onChanged }) {
  const full = scope === 'admin' || scope === 'manager';
  const canRefund = full || (council && scope === 'worker');
  const tabs = creating ? [['info', '부스 정보']]
    : booth.archived ? [['queue','기존 예약'], ['sales','매출·환불']]
    : booth.id==='council-donate' ? [['sales','기부 내역']]
    : council ? [['sell', '현장 결제'], ['queue', '예약'], ...(canRefund ? [['sales','환불 요청']] : [])]
    : full ? [['sell', '현장 결제'], ['queue', '예약'], ['info', '부스 정보'], ['sales', '매출']]
    : [['sell', '현장 결제'], ['queue', '예약']];
  const openSettings = !booth.archived && (admin || councilAdmin) && !council && booth.id!=='council-donate' && location.pathname.endsWith('/booth-management.html');
  const showRefunds=canRefund && !creating && location.hash==='#refunds' &&
    new URLSearchParams(location.search).get('booth')===booth.id;
  const [tab, setTab] = useState(showRefunds || booth.archived ? 'sales' : (openSettings || (location.hash==='#banner' && scope==='manager' && !council)) ? 'info' : tabs[0][0]);
  const [requests, setRequests] = useState([]);
  const [inboxMessage, setInboxMessage] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setRequests([]); setInboxMessage('');
    if (creating || !canRefund) return;
    let current = true, generation = 0;
    const stop = onSnapshot(doc(db,'info','booths','items',booth.id,'staff','refunds'), async () => {
      const token = ++generation;
      try {
        const data = await desk('refundInbox',{boothId:booth.id});
        if (current && token===generation) {setRequests(data.rows); setInboxMessage(''); setRevision(n=>n+1);}
      } catch (error) { if (current) setInboxMessage(friendlyError(error)); }
    }, error=>setInboxMessage(friendlyError(error)));
    return () => {current=false; stop();};
  },[booth.id,creating,canRefund]);
  return (
    <>
      {!creating && booth.id!=='council-donate' && <BoothHeader booth={booth} council={council} rooms={rooms} canRest={full && !council && !booth.archived} onChanged={onChanged} />}
      {council && canRefund && (
        <a className="bm-card bm-link-card" href={base + 'reservation/admin.html'}>
          <span><b>학생회 예약 운영실 열기</b><small>대기 줄·보류·노쇼·메뉴·운영 중단을 관리해요</small></span><span aria-hidden="true">›</span>
        </a>
      )}
      {inboxMessage && <p role="status">{inboxMessage}</p>}
      {requests.length > 0 && <button className="bm-btn bm-btn--primary" onClick={()=>setTab('sales')}>환불 요청 {requests.length}건 확인</button>}
      {tabs.length > 1 && (
        <div className="bm-tabs" role="tablist" style={{ '--bm-tabs': tabs.length }}>
          {tabs.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className={`plain${tab === key ? ' on' : ''}`} onClick={() => setTab(key)}>{label}</button>
          ))}
        </div>
      )}
      {tab === 'sell' && <SellTab key={booth.id} boothId={booth.id} council={council} canStock={full && !council} canSetQr={full || councilAdmin} />}
      {tab === 'queue' && <QueueTab boothId={booth.id} council={council} scope={scope} />}
      {tab === 'info' && <InfoTab booth={booth} creating={creating} admin={admin} councilAdmin={councilAdmin} rooms={rooms} categories={categories} onSaved={onChanged} />}
      {tab === 'info' && scope==='manager' && !councilAdmin && !admin && !creating && !booth.archived && <BoothBanner key={booth.id} boothId={booth.id} />}
      {tab === 'sales' && <SalesTab readOnly={scope === 'donation'} boothId={booth.id} requests={requests} revision={revision} />}
    </>
  );
}

function BoothHeader({ booth, council, rooms, canRest, onChanged }) {
  const [councilPause, setCouncilPause] = useState(null);
  const [minutes,setMinutes] = useState('');
  useEffect(()=>{
    const remaining=Number(booth.breakUntil)-Date.now();
    if (council || !(remaining>0) || remaining>86400000) return;
    const timer=setTimeout(onChanged,remaining+100);
    return ()=>clearTimeout(timer);
  },[booth.breakUntil,council,onChanged]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!council) return;
    let current = true;
    call('getPublicSettings').then((s) => { if (current) setCouncilPause(s.pause || null); }).catch(() => {});
    return () => { current = false; };
  }, [council]);
  const resting = council ? !!councilPause : isResting(booth);
  const until = !council && Number(booth.breakUntil) > Date.now() ? new Date(booth.breakUntil).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '';
  async function rest(minutes) {
    setBusy(true); setMessage('');
    try { await desk('rest', { boothId: booth.id, minutes }); setPicking(false); onChanged(); }
    catch (error) { setMessage(friendlyError(error)); } finally { setBusy(false); }
  }
  return (
    <section className="bm-head">
      <h2>{booth.name}</h2>
      <p>{[booth.floor && `${booth.floor}층`, roomName(rooms, booth), booth.category].filter(Boolean).join(' · ')}{!council && booth.visible === false ? ' · 지도 비공개' : ''}</p>
      <div className="bm-head__row">
        <span className={`bm-status ${booth.archived || resting ? 'rest' : 'open'}`}>{booth.archived ? '운영 종료' : resting ? `휴식 중${until ? ` · ${until}까지` : ''}` : '● 영업 중'}</span>
        {canRest && (resting
          ? <button type="button" className="plain bm-chip" disabled={busy} onClick={() => rest(0)}>영업 재개</button>
          : <button type="button" className="plain bm-chip" aria-expanded={picking} onClick={() => setPicking(!picking)}>☕ 휴식하기</button>)}
        {!booth.archived && <a className="bm-chip" href={`${base}festival/?booth=${encodeURIComponent(booth.id)}`}>🗺 지도에서 보기</a>}
      </div>
      {picking && !resting && (
        <div className="bm-head__rest" role="group" aria-label="휴식 시간">
          {[10, 20, 30, 60].map((m) => <button key={m} type="button" className="plain bm-chip" disabled={busy} onClick={() => rest(m)}>{m}분</button>)}
          <form onSubmit={e=>{e.preventDefault(); const n=Number(minutes); if (!busy && Number.isInteger(n) && n>=1 && n<=1440) rest(n);}}>
            <label>직접 입력 <input type="number" inputMode="numeric" min="1" max="1440" required value={minutes} onChange={e=>setMinutes(e.target.value)}/> 분</label>
            <button className="plain bm-chip" disabled={busy}>휴식 시작</button>
          </form>
        </div>
      )}
      {message && <p className="bm-head__msg" role="status">{message}</p>}
    </section>
  );
}

function SellTab({ boothId, council, canStock, canSetQr }) {
  const [enabled, setEnabled] = useState(null);
  const [onsiteOnly, setOnsiteOnly] = useState(false);
  const [ahead, setAhead] = useState('1');
  const pending = useRef(null);
  const running = useRef(false);
  const [products, setProducts] = useState(null);
  const [cart, setCart] = useState([]);
  const [picking, setPicking] = useState(null);
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);
  const [settingsError, setSettingsError] = useState('');
  const [productsError, setProductsError] = useState('');
  useActionProgress(busy || (!products && !productsError), busy ? "현장 결제 요청을 처리하고 있어요" : "상품을 불러오고 있어요");
  function refresh() {
    setProducts(null);
    setEnabled(null);
    setCart([]);
    setSettingsError('');
    setProductsError('');
    setRevision((n) => n + 1);
  }
  useEffect(() => {
    let current = true;
    desk('onsiteQrSettings', { boothId }).then((settings) => {
      if (current) {
        setEnabled(settings.enabled);
        setOnsiteOnly(settings.reservationEnabled === false);
        setAhead(String(settings.alertAhead ?? 1));
      }
    }).catch((error) => { if (current) setSettingsError(friendlyError(error)); });
    loadProducts(boothId).then((list) => {
      if (current) setProducts(list);
    }).catch((error) => { if (current) setProductsError(friendlyError(error)); });
    return () => { current = false; };
  }, [boothId, revision]);
  async function run(work) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setMessage('');
    try { await work(); } catch (error) { setMessage(friendlyError(error)); } finally { running.current = false; setBusy(false); }
  }
  // 담은 줄: 같은 메뉴라도 옵션이 다르면 다른 줄이다.
  const items = cart.filter((line) => products?.[line.index] && !products[line.index].soldOut)
    .map(({ key, ...line }) => line);
  const total = items.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const count = items.reduce((sum, line) => sum + line.quantity, 0);
  const countOf = (index) => cart.filter((line) => line.index === index).reduce((sum, line) => sum + line.quantity, 0);
  function addLine(index, choices = []) {
    const p = products[index], key = lineKey(index, choices);
    setCart((prev) => {
      const found = prev.find((line) => line.key === key);
      if (found) return prev.map((line) => line === found ? { ...line, quantity: Math.min(99, line.quantity + 1) } : line);
      return [...prev, { key, index, productId: p.productId, name: p.name, price: p.price, unitPrice: linePrice(p, choices), label: lineName(p, choices), choices, quantity: 1 }];
    });
  }
  const stepLine = (key, delta) => setCart((prev) => prev.map((line) => line.key === key ? { ...line, quantity: Math.min(99, line.quantity + delta) } : line).filter((line) => line.quantity > 0));
  const plainKey = (index) => lineKey(index, []);
  const limited = index => council && (countOf(index) >= 10 || count >= 30 ||
    (!countOf(index) && items.length >= 10) || total + products[index].price > 500000);
  async function issue() {
    const lines = council
      ? items.map(line => ({menuId:products[line.index].id,quantity:line.quantity}))
      : items.map(({index,productId,name,price,quantity,choices}) => ({index,productId,name,price,quantity,...(choices.length ? {choices} : {})}));
    const key = JSON.stringify(lines);
    if (pending.current?.key !== key) pending.current = {key,operationId:crypto.randomUUID()};
    const payload = {items:lines,operationId:pending.current.operationId};
    let order;
    try {
      order = council
        ? await call('issueCouncilOnsiteOrder', payload, { limitedUseAppCheckTokens: true })
        : await desk('order', { boothId, ...payload });
    } catch (error) {
      if (error.code === 'functions/already-exists') pending.current = null;
      throw error;
    }
    pending.current = null;
    setQr({ boothId, orderId:order.orderId, value: order.paymentUrl || makePaymentUrl(order), total:order.amount ?? total, items: items.map((line) => ({ name: line.label, quantity: line.quantity })), issuedAt: serverTime(), expiresAt: order.expiresAt });
    setCart([]);
  }
  return (
    <div className="bm-panel">
      <div className="bm-card">
        <label className="bm-switch">
          <span><b>현장 QR 결제</b><small>{canSetQr ? '끄면 이미 발급한 QR도 결제가 안 돼요' : '설정은 관리자가 변경할 수 있어요'}</small></span>
          <input type="checkbox" role="switch" checked={enabled === true} disabled={!canSetQr || enabled === null || busy}
            onChange={(e) => { const next = e.target.checked; run(async () => { const r = await desk('setOnsiteQrEnabled', { boothId, enabled: next }); setEnabled(r.enabled); setQr(null); }); }} />
        </label>
        {settingsError && <p className="bm-message" role="status">QR 설정을 불러오지 못했어요. {settingsError}</p>}
      </div>
      {canSetQr && enabled !== null && <form className="bm-card bm-queue-policy" onSubmit={e => {
        e.preventDefault();
        run(async () => {
          await desk('setQueueSettings',{boothId,reservationEnabled:!onsiteOnly,alertAhead:Number(ahead)});
          setMessage('예약·알림 설정을 저장했어요.');
        });
      }}>
        <label className="bm-switch"><span><b>현장 결제만 받기</b><small>새 예약을 막고 기존 예약은 유지해요.</small></span>
          <input type="checkbox" role="switch" checked={onsiteOnly} disabled={busy} onChange={e=>setOnsiteOnly(e.target.checked)} />
        </label>
        <label>앞에 몇 팀 남으면 알릴까요?
          <input type="number" min="1" max="99" required inputMode="numeric" value={ahead} disabled={busy} onChange={e=>setAhead(e.target.value)} />
        </label>
        <small>1~99팀 중 선택해요. 기본은 1팀이고 내 차례에도 알려요.</small>
        {onsiteOnly && !enabled && <small>현장 결제를 받으려면 위의 현장 QR 결제를 켜세요.</small>}
        <button className="plain bm-btn bm-btn--ghost" disabled={busy || (onsiteOnly && !enabled)}>예약·알림 설정 저장</button>
        {message && <span role="status">{message}</span>}
      </form>}
      <div className="bm-card">
        {council && <small>메뉴당 10개 · 최대 10종, 총 30개 · 500,000원까지</small>}
        <div className="bm-card__head"><h3>결제할 상품 선택</h3><button type="button" className="plain bm-btn bm-btn--ghost bm-btn--sm" disabled={busy} onClick={refresh}>새로고침</button></div>
        <p className="bm-sub">{enabled === false ? '현장 QR 결제가 꺼져 있어 결제 QR을 띄울 수 없어요.' : '수량을 정하고 아래 버튼으로 결제 QR을 띄워요.'}</p>
        {productsError ? <p className="bm-message" role="status">상품 목록을 불러오지 못했어요. {productsError}</p>
          : products === null ? <p className="bm-note">상품을 불러오는 중이에요…</p>
          : products.length === 0 ? <p className="bm-note">등록된 메뉴가 없어요.{canStock ? ' 부스 정보 탭에서 메뉴를 추가하세요.' : ''}</p>
          : <ul className="bm-products">
            {products.map((p, index) => (
              <li key={`${index}-${p.name}`} className={p.soldOut ? 'sold' : ''}>
                <span className="bm-products__name"><b>{p.name}{products.some((other,i) => i !== index && other.name === p.name) && ` · ${p.description || '메뉴 ' + (index + 1)}`}{p.soldOut && <em className="bm-tag">{council ? '판매 중지' : '재료 소진'}</em>}</b><small>{won(p.price)}{startsFrom(p) && '부터'}</small></span>
                {canStock && (
                  <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--sm" disabled={busy}
                    onClick={() => run(async () => { await desk('stock', { boothId, index, productId: p.productId, name: p.name, soldOut: !p.soldOut }); refresh(); })}>
                    {p.soldOut ? '판매 재개' : '소진'}
                  </button>
                )}
                {!p.soldOut && p.price >= 0 && (hasOptions(p) && !council ? (
                  <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--sm bm-pick" disabled={enabled === false} onClick={() => setPicking(index)}>
                    + 담기{countOf(index) > 0 && <b>{countOf(index)}</b>}
                  </button>
                ) : (
                  <span className="bm-stepper" aria-label={`${p.name} 수량`}>
                    <button type="button" className="plain" aria-label={`${p.name} 하나 빼기`} disabled={!countOf(index) || enabled === false} onClick={() => stepLine(plainKey(index), -1)}>−</button>
                    <output>{countOf(index)}</output>
                    <button type="button" className="plain" aria-label={`${p.name} 하나 더하기`} disabled={enabled !== true || limited(index)} onClick={() => addLine(index)}>+</button>
                  </span>
                ))}
              </li>
            ))}
          </ul>}
      </div>
      {cart.some((line) => line.choices.length) && (
        <div className="bm-card">
          <h3>옵션 고른 메뉴</h3>
          <ul className="bm-products">
            {cart.filter((line) => line.choices.length).map((line) => (
              <li key={line.key}>
                <span className="bm-products__name"><b>{line.label}</b><small>{won(line.unitPrice)}</small></span>
                <span className="bm-stepper" aria-label={`${line.label} 수량`}>
                  <button type="button" className="plain" aria-label={`${line.label} 하나 빼기`} onClick={() => stepLine(line.key, -1)}>−</button>
                  <output>{line.quantity}</output>
                  <button type="button" className="plain" aria-label={`${line.label} 하나 더하기`} onClick={() => stepLine(line.key, 1)}>+</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!canSetQr && message && <p className="bm-message" role="status">{message}</p>}
      {picking !== null && products?.[picking] && <OptionSheet product={products[picking]} onClose={() => setPicking(null)} onAdd={(choices) => { addLine(picking, choices); setPicking(null); }} />}
      <div className="bm-paybar">
        <span><small>합계 {count}개</small><strong>{won(total)}</strong></span>
        <button type="button" className="plain bm-btn bm-btn--primary" disabled={busy || !items.length || enabled !== true} onClick={() => run(issue)}>결제 QR 발급</button>
      </div>
      {qr && <PaymentQrSheet qr={qr} onClose={() => setQr(null)} />}
    </div>
  );
}

// 구매자가 휴대폰으로 찍기 쉽게 QR을 화면 가득 크게 띄운다. 서버가 지정한 시각에 만료된다.
function PaymentQrSheet({ qr, onClose }) {
  const now=useServerTimer();
  const [result,setResult] = useState(null);
  const [warning,setWarning] = useState('');
  const [cancelling,setCancelling] = useState(false);
  const left = Math.max(0, Math.ceil(((qr.expiresAt || qr.issuedAt + QR_SECONDS * 1000) - now) / 1000));
  const live = left > 0 && !result;
  useEffect(() => {
    if (!live) return;
    let lock, closed = false;
    navigator.wakeLock?.request('screen').then(l => {
      if (closed) return l.release();
      lock = l;
    }).catch(() => {});
    const stop = onSnapshot(doc(db,'bank','checkout','onsiteStatus',qr.orderId), snap => {
      if (snap.metadata?.fromCache) return;
      const status = snap.data();
      if (['paid','cancelled'].includes(status?.status)) setResult(status);
      else if (!status) setWarning('결제 내역에서 입금 여부를 확인하세요.');
    }, () => setWarning('실시간 확인이 중단됐어요. 결제 내역을 확인하세요.'));
    return () => { closed = true; stop(); lock?.release?.().catch(() => {}); };
  }, [live,qr.orderId]);
  async function cancel() {
    if (cancelling || !window.confirm('이 QR을 취소할까요? 취소하면 결제할 수 없어요.')) return;
    setCancelling(true);
    try {
      setResult(await desk('cancelOnsiteOrder',{boothId:qr.boothId,orderId:qr.orderId}));
    } catch { setWarning('취소를 확인하지 못했어요. 결제 내역을 먼저 확인하세요.'); }
    finally { setCancelling(false); }
  }
  return (
    <div className="bm-qr" role="dialog" aria-modal="true" aria-label="현장 결제 QR">
      <p className="bm-qr__amount">{won(result?.amount ?? qr.total)}</p>
      <p className="bm-qr__items">{qr.items.map((line) => `${line.name} ${line.quantity}개`).join(' · ')}</p>
      {live ? <>
        <div className="bm-qr__code">
          <QRCodeSVG value={qr.value} size={512} level="M" title={`${won(qr.total)} 현장 결제 QR`} />
        </div>
        <p className="bm-qr__hint">구매자가 복성페이 앱의 <b>QR 결제</b>로 찍어요</p>
        <p className={`bm-qr__timer${left <= 30 ? ' soon' : ''}`}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} 남음</p>
        <small>닫아도 만료 전까지 결제할 수 있어요.</small>
        <button type="button" className="plain bm-btn bm-btn--ghost" disabled={cancelling} onClick={cancel}>주문 취소</button>
      </> : <p role="status">{result?.status === 'paid' ? '결제 완료 · 영수증 '+result.receipt :
        result ? '주문을 취소했어요.' : 'QR이 만료됐어요. 결제 내역을 확인하세요.'}</p>}
      {!result && warning && <p role="alert">{warning}</p>}
      <button type="button" className="plain bm-btn bm-btn--primary bm-btn--block" disabled={cancelling} onClick={onClose}>{result ? '다음 결제' : '닫기'}</button>
    </div>
  );
}

// 예약 관리: 학생회 운영실 대기열과 같은 방식이다.
// 앞 10팀은 순서 없이 처리하고, 누른 처리는 바로 서버로 보낸다.
// 되돌리기 어려운 처리(미수령, 학생회 수령)는 먼저 확인 창을 띄우고, 잘못 누른 처리는 '기록'에서 되돌린다.
const PROCESS_WINDOW = 10;
const IN_LINE = ['waiting', 'called', 'preparing', 'ready'];
const SHORT_LABELS = { picked_up: '수령', ready: '준비 완료', held: '보류', no_show: '미수령' };
const DONE_LABELS = { picked_up: '수령 완료', ready: '준비 완료', held: '보류', no_show: '미수령' };
const COUNCIL_ACTIONS = { picked_up: 'pickup', held: 'hold', no_show: 'no_show' };
const HISTORY_TYPES = { pickup: '수령 완료', hold: '보류', no_show: '미수령', cancel: '취소', undo: '되돌림', cooking_start: '조리 시작', cooking_complete: '조리 완료' };
const BOARD_HELP = {
  queue: `앞 ${PROCESS_WINDOW}팀은 순서 없이 처리 · 잘못 누르면 기록에서 되돌려요`,
  held: '보류한 팀은 줄에서 빠져 여기 모여요',
  no_show: '표시된 시간 안에 오면 수령으로 바꿀 수 있어요',
  history: '최근 10분 처리 · 팀마다 가장 최근 처리만 되돌려요',
  councilHistory: '최근 처리 기록 · 수령은 되돌릴 수 없어요',
};
const clock = (ms) => new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' });

function QueueTab({ boothId, council, scope }) {
  const [rows, setRows] = useState(null);
  const [view, setView] = useState('queue');
  const [busy, setBusy] = useState({});
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState(null);
  const [timing,setTiming]=useState(null);
  const [, tick] = useState(0);
  const sync=useQueueRefresh({scope:boothId,load:loadQueue});
  useActionProgress(Object.keys(busy).length > 0 || (rows === null && !sync.stale && !message), rows === null ? "예약 목록을 불러오고 있어요" : "예약 상태를 변경하고 있어요");
  const canDecide = council || scope !== 'worker';
  // 학생회 기록은 학생회 예약 서버의 운영 기록을 쓰고, 관리자만 볼 수 있다.
  const showHistory = !council || scope === 'admin' || scope === 'worker';
  async function loadQueue(current) {
    const result=await desk('queue',{boothId});
    if(!current())return;
    setTiming({anchor:(result.serverNow ?? serverTime())-performance.now(),
      grace:result.noShowGraceSeconds ?? 60,list:result.noShowListSeconds ?? 180});
    setRows(result.rows || []);
  }
  async function loadHistory() {
    if (!council) return;
    setHistory((await call('recentReservationHistory')).rows || []);
  }
  useEffect(() => {
    const timer=setInterval(()=>tick(n=>n+1),1000);
    return ()=>clearInterval(timer);
  }, [boothId]);
  useEffect(() => {
    if (view === 'history') loadHistory().catch((error) => setMessage(friendlyError(error)));
  }, [view, boothId]);

  const all = rows || [];
  const line = all.filter((r) => IN_LINE.includes(r.status));
  const held = all.filter((r) => r.status === 'held');
  const now = timing ? timing.anchor+performance.now() : serverTime();
  const missed = all.filter((r) => r.status === 'no_show' && r.missedAt && timing && now<r.missedAt+timing.list*1000)
    .sort((a, b) => b.missedAt - a.missedAt);
  const handled = all.filter((r) => r.handledAt).sort((a, b) => b.handledAt - a.handledAt);
  const graceLeft = (r) => timing ? Math.max(0,Math.ceil((r.missedAt+timing.grace*1000-now)/1000)) : 0;
  const label = (r) => r.reservationNo || (council ? `${r.number}번` : boothId+'-'+String(r.number).padStart(4,'0'));
  const who = (r) => `${label(r)} ${r.name || ''}`.trim();

  // 줄마다 누를 수 있는 처리. 부스는 서버가 알려 준 처리만, 학생회는 운영실과 같은 규칙으로 정한다.
  function actionsFor(r, index) {
    if (council) {
      if (r.status === 'no_show') return graceLeft(r) > 0 ? ['picked_up'] : [];
      if (r.status === 'held') return canDecide ? ['picked_up', 'no_show'] : ['picked_up'];
      if (index >= PROCESS_WINDOW) return [];
      return canDecide ? ['picked_up', 'no_show', 'held'] : ['picked_up'];
    }
    if (r.status === 'no_show' && graceLeft(r) <= 0) return [];
    return [r.next, ...(r.alternatives || [])].filter(Boolean);
  }
  // 되돌리기 어려운 처리만 한 번 더 묻는다.
  function confirmText(r, next) {
    if (next === 'no_show') return `${who(r)}을(를) 미수령 처리할까요?\n${timing.grace}초 안에 오면 미수령 탭에서 수령으로 바꿀 수 있어요.`;
    if (council && next === 'picked_up') return `${who(r)}을(를) 수령 완료로 처리할까요?\n학생회 예약은 수령 처리를 되돌릴 수 없어요.`;
    return '';
  }

  async function run(id, work, done) {
    if (busy[id]) return;
    setBusy((prev) => ({ ...prev, [id]: true }));
    setMessage('');
    try { await work(); setMessage(done); } catch (error) { setMessage(friendlyError(error)); }
    await sync.refresh();
    setBusy((prev) => { const copy = { ...prev }; delete copy[id]; return copy; });
    if (view === 'history') loadHistory().catch(() => {});
  }
  function act(r, next) {
    const ask = confirmText(r, next);
    if (ask && !window.confirm(ask)) return;
    run(r.id, () => (council
      ? call('staffAction', { reservationId: r.id, action: COUNCIL_ACTIONS[next], operationId: crypto.randomUUID() })
      : desk('advance', { boothId, rowId: r.id, next })), `${who(r)} ${DONE_LABELS[next]} 처리했어요.`);
  }
  function undoBooth(r) {
    if (!window.confirm(`${who(r)}의 '${DONE_LABELS[r.status] || statusText[r.status]}' 처리를 되돌릴까요?\n'${statusText[r.previous] || r.previous}' 상태로 돌아가요.`)) return;
    run(r.id, () => desk('undo', { boothId, rowId: r.id, status: r.status }), `${who(r)}을(를) ${statusText[r.previous] || r.previous} 상태로 되돌렸어요.`);
  }
  function undoCouncil(h) {
    if (!window.confirm(`${h.reservationNo}의 '${HISTORY_TYPES[h.type] || h.type}' 처리를 되돌릴까요?\n원래 기록은 지워지지 않아요.`)) return;
    run(h.id, () => call('undoReservationEvent', { eventId: h.id, operationId: crypto.randomUUID() }), `${h.reservationNo}을(를) 되돌렸어요.`);
  }

  // 매초 다시 그리므로 컴포넌트가 아닌 함수로 그린다(버튼이 새로 만들어지지 않게).
  function row(r, { position = null, actions = [], sub = '' } = {}) {
    const later = actions.length === 0 && position;
    const sending = sync.stale || !!busy[r.id];
    return (
      <li key={r.id} className={`bm-q${sending ? ' is-pending' : ''}${later ? ' bm-q--later' : ''}`}>
        <ReservationDetails row={r}>
        {position ? <span className="bm-q__pos">{position}</span> : null}
        <span className="bm-q__info">
          <b>{label(r)} <span>{r.name || '예약'}</span></b>
          <small>{[r.onsite && '현장 결제', sub || r.menu, ['preparing','ready'].includes(r.status) && statusText[r.status]].filter(Boolean).join(' · ')}</small>
        </span>
        </ReservationDetails>
        {actions.length > 0 && (
          <span className="bm-q__actions">
            {actions.map((next, i) => (
              <button key={next} type="button" disabled={sending} className={`plain bm-qbtn${i === 0 ? ' bm-qbtn--main' : ''}`} aria-label={`${label(r)} ${DONE_LABELS[next]}`} onClick={() => act(r, next)}>
                {SHORT_LABELS[next] || next}
              </button>
            ))}
          </span>
        )}
      </li>
    );
  }
  function historyRow(key, title, sub, onUndo, sending, ticket) {
    const info = <span className="bm-q__info"><b>{title}</b><small>{sub}</small></span>;
    return (
      <li key={key} className={`bm-q${sending ? ' is-pending' : ''}`}>
        {ticket ? <ReservationDetails row={ticket}>{info}</ReservationDetails> : info}
        {onUndo && <span className="bm-q__actions"><button type="button" disabled={sending} className="plain bm-qbtn bm-qbtn--undo" onClick={onUndo}>되돌리기</button></span>}
      </li>
    );
  }

  let list;
  if (rows === null) list = <p className="bm-note">{sync.stale?'연결을 확인해 주세요.':'불러오는 중이에요…'}</p>;
  else if (view === 'held') {
    list = held.length ? <ul className="bm-qlist">{held.map((r) => row(r, { actions: actionsFor(r) }))}</ul> : <p className="bm-empty">보류한 팀이 없어요.</p>;
  } else if (view === 'no_show') {
    list = missed.length ? (
      <ul className="bm-qlist">
        {missed.map((r) => { const left = graceLeft(r); return row(r, { actions: actionsFor(r), sub: `${r.menu ? `${r.menu} · ` : ''}${left > 0 ? `${left}초 남음` : '만료됨'}` }); })}
      </ul>
    ) : <p className="bm-empty">미수령 팀이 없어요.</p>;
  } else if (view === 'history') {
    if (council) {
      list = history === null ? <p className="bm-note">기록을 불러오는 중이에요…</p>
        : history.length ? <ul className="bm-qlist">{history.slice(0, 30).map((h) => historyRow(h.id,
          <>{h.reservationNo} <span>{HISTORY_TYPES[h.type] || h.type}</span></>,
          `${clock(h.occurredAt)} · ${h.actorNameSnapshot || '처리자 미확인'}`, h.undoable ? () => undoCouncil(h) : null, !!busy[h.id], all.find(r => r.id === h.reservationId || (r.reservationNo && r.reservationNo === h.reservationNo))))}</ul>
        : <p className="bm-empty">처리 기록이 없어요.</p>;
    } else {
      list = handled.length ? <ul className="bm-qlist">{handled.map((r) => historyRow(r.id,
        <>{label(r)} <span>{r.name || '예약'}</span></>,
        `${clock(r.handledAt)} · ${statusText[r.previous] || r.previous} → ${DONE_LABELS[r.status] || statusText[r.status]}`, () => undoBooth(r), !!busy[r.id], r))}</ul>
        : <p className="bm-empty">최근 10분 안에 처리한 팀이 없어요.</p>;
    }
  } else {
    const front = line.slice(0, PROCESS_WINDOW);
    const rest = line.slice(PROCESS_WINDOW);
    list = line.length ? (
      <ul className="bm-qlist">
        {front.map((r, i) => row(r, { position: i + 1, actions: actionsFor(r, i) }))}
        {rest.length > 0 && <li className="bm-qlist__divider">{PROCESS_WINDOW + 1}번째부터는 앞 팀이 빠지면 처리할 수 있어요</li>}
        {rest.map((r, i) => row(r, { position: PROCESS_WINDOW + i + 1 }))}
      </ul>
    ) : <p className="bm-empty">지금 기다리는 팀이 없어요.</p>;
  }

  const counts = { queue: line.length, held: held.length, no_show: missed.length, history: council ? null : handled.length };
  const views = [['queue', '대기열'], ['held', '보류'], ['no_show', '미수령'], ...(showHistory ? [['history', '기록']] : [])];
  return (
    <div className="bm-panel">
      <div className="bm-card bm-board">
        <div className="bm-board__switch" role="tablist" aria-label="보기 선택">
          {views.map(([key, text]) => (
            <button key={key} type="button" role="tab" aria-selected={view === key} className={`plain${view === key ? ' on' : ''}`} onClick={() => setView(key)}>
              {text} {counts[key] !== null && <b>{rows ? counts[key] : '·'}</b>}
            </button>
          ))}
        </div>
        <p className="bm-sub">{BOARD_HELP[council && view === 'history' ? 'councilHistory' : view]}</p>
        <p className="bm-sub" role="status">{sync.text}</p>
        {sync.stale && <button type="button" className="secondary" onClick={sync.refresh}>다시 확인</button>}
        {list}
        {!canDecide && <p className="bm-note">보류·미수령 처리는 부스 관리자가 해요.</p>}
      </div>
      {message && <p className="bm-message" role="status">{message}</p>}
    </div>
  );
}

// 부스 정보 탭의 메뉴 한 개(펼치면 편집). 입력값은 문자열로 들고 있다가 저장할 때 숫자로 바꾼다.
const menuForm = (p) => ({
  productId: p.productId, name: p.name || '', price: String(p.price ?? ''), description: p.description || '',
  optionGroups: (p.optionGroups || []).map((g) => ({ name: g.name, multi: g.multi === true, required: g.required === true, options: g.options.map((o) => ({ name: o.name, extra: String(o.extra ?? 0) })) })),
});
const emptyGroup = () => ({ name: '', multi: false, required: false, options: [{ name: '', extra: '0' }] });
const wholeWon = (value, max) => /^\d+$/.test(String(value).trim()) && Number(value) <= max;
function menuProblem(p) {
  if (!p.name.trim()) return '이름을 적어 주세요.';
  if (!wholeWon(p.price, 1000000)) return '가격을 0~1,000,000원 사이 숫자로 적어 주세요.';
  for (const g of p.optionGroups) {
    if (!g.name.trim()) return '옵션 묶음 이름을 적어 주세요.';
    if (!g.options.length) return `${g.name}에 항목을 하나 이상 넣어 주세요.`;
    if (g.options.some((o) => !o.name.trim())) return `${g.name}의 항목 이름을 적어 주세요.`;
    if (g.options.some((o) => !wholeWon(o.extra || '0', 100000))) return `${g.name}의 추가금을 0~100,000원 사이 숫자로 적어 주세요.`;
  }
  return '';
}
const menuPayload = (p) => ({
  productId: p.productId ?? null, name: p.name.trim(), price: Number(p.price), description: p.description.trim(),
  ...(p.optionGroups.length ? { optionGroups: p.optionGroups.map((g) => ({ name: g.name.trim(), multi: g.multi, required: g.required, options: g.options.map((o) => ({ name: o.name.trim(), extra: Number(o.extra || 0) })) })) } : {}),
});
const menuChips = (p) => p.optionGroups.length ? p.optionGroups.map((g) => ({ text: [g.name || '이름 없는 옵션', g.multi ? '복수 선택' : '하나 선택', g.required && '필수'].filter(Boolean).join(' · ') }))
  : [{ text: '옵션 없음', none: true }];

function MenuEditor({ menu, index, open, onToggle, onChange, onDelete }) {
  const setGroup = (gi, patch) => onChange({ optionGroups: menu.optionGroups.map((g, i) => (i === gi ? { ...g, ...patch } : g)) });
  const setOption = (gi, oi, patch) => setGroup(gi, { options: menu.optionGroups[gi].options.map((o, i) => (i === oi ? { ...o, ...patch } : o)) });
  const title = menu.name.trim() || `메뉴 ${index + 1}`;
  return (
    <section className={`bm-menu${open ? ' open' : ''}`}>
      <button type="button" className="plain bm-menu__head" aria-expanded={open} onClick={onToggle}>
        <span className="bm-menu__title">
          <span><b>{title}</b><small>{menu.price !== '' ? won(menu.price) : ''}</small></span>
          {!open && <span className="bm-menu__chips">{menuChips(menu).map((c, i) => <em key={i} className={c.none ? 'none' : ''}>{c.text}</em>)}</span>}
        </span>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="bm-menu__body">
          <div className="bm-menu__row">
            <input aria-label="메뉴 이름" placeholder="메뉴 이름" maxLength={60} value={menu.name} onChange={(e) => onChange({ name: e.target.value })} />
            <input aria-label="가격(원)" placeholder="가격(원)" className="bm-menu__price" type="number" inputMode="numeric" min="0" max="1000000" step="1"
              value={menu.price} onChange={(e) => onChange({ price: e.target.value })} />
          </div>
          <input aria-label="설명" placeholder="설명 (선택)" maxLength={200} value={menu.description} onChange={(e) => onChange({ description: e.target.value })} />
          {menu.optionGroups.map((g, gi) => (
            <div key={gi} className="bm-optgroup">
              <div className="bm-optgroup__head">
                <input aria-label="옵션 묶음 이름" placeholder="옵션 묶음 이름 (예: 맵기)" maxLength={30} value={g.name} onChange={(e) => setGroup(gi, { name: e.target.value })} />
                <button type="button" className="plain bm-icon-btn" aria-label={`${g.name || '옵션 묶음'} 삭제`} onClick={() => onChange({ optionGroups: menu.optionGroups.filter((_, i) => i !== gi) })}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
                </button>
              </div>
              <div className="bm-optgroup__flags">
                <label className="bm-check"><input type="checkbox" checked={g.multi} onChange={(e) => setGroup(gi, { multi: e.target.checked })} />복수 선택</label>
                <label className="bm-check"><input type="checkbox" checked={g.required} onChange={(e) => setGroup(gi, { required: e.target.checked })} />필수 선택</label>
              </div>
              {g.options.map((o, oi) => (
                <div key={oi} className="bm-optrow">
                  <input aria-label="항목 이름" placeholder="항목 (예: 보통맛)" maxLength={30} value={o.name} onChange={(e) => setOption(gi, oi, { name: e.target.value })} />
                  <label className="bm-optrow__extra"><span aria-hidden="true">+</span><input aria-label={`${o.name || '항목'} 추가금(원)`} type="number" inputMode="numeric" min="0" max="100000" step="1" value={o.extra} onChange={(e) => setOption(gi, oi, { extra: e.target.value })} /></label>
                  <button type="button" className="plain bm-icon-btn" aria-label={`${o.name || '항목'} 삭제`} disabled={g.options.length <= 1}
                    onClick={() => setGroup(gi, { options: g.options.filter((_, i) => i !== oi) })}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                </div>
              ))}
              <button type="button" className="plain bm-textbtn" disabled={g.options.length >= 10} onClick={() => setGroup(gi, { options: [...g.options, { name: '', extra: '0' }] })}>+ 항목 추가</button>
            </div>
          ))}
          <button type="button" className="plain bm-textbtn bm-optgroup__add" disabled={menu.optionGroups.length >= 5} onClick={() => onChange({ optionGroups: [...menu.optionGroups, emptyGroup()] })}>+ 옵션 묶음 추가</button>
          <div className="bm-menu__actions">
            <button type="button" className="plain bm-btn bm-btn--danger" onClick={onDelete}>삭제</button>
            <button type="submit" className="plain bm-btn bm-btn--primary">저장하기</button>
          </div>
        </div>
      )}
    </section>
  );
}

function InfoTab({ booth, creating, admin, councilAdmin, rooms, categories, onSaved }) {
  const [creationKey] = useState(() => creating ? crypto.randomUUID() : null);
  const roomValue = (b) => (b.roomId && b.floor ? `${b.floor}:${b.floor === 5 && b.roomId === 'math2' ? 'math1' : b.roomId}` : '');
  const [form, setForm] = useState(() => ({
    name: booth.name || '', category: booth.category || categories[0] || '기타', description: booth.description || '', shortcutUrl: booth.shortcutUrl || '',
    products: (booth.products || []).map(menuForm),
    acceptIssuedQr: booth.acceptIssuedQr !== false, visible: !!booth.visible, bingoSpot: booth.bingoSpot || (booth.bingoDonation === true ? 'donation' : ''), room: roomValue(booth),
  }));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
  const setProduct = (index, patch) => set({ products: form.products.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  const [openMenu, setOpenMenu] = useState(-1);
  const categoryOptions = categories.length ? categories : [form.category];
  const [floorText, roomId] = (form.room || '').split(':');
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    if (admin && !roomId && !['council-photo','council-keyring'].includes(booth.id)) {
      setMessage('위치를 검색한 뒤 결과에서 선택하세요.'); return;
    }
    const broken = form.products.findIndex(menuProblem);
    if (broken >= 0) { setOpenMenu(broken); setMessage(`메뉴 ${broken + 1}: ${menuProblem(form.products[broken])}`); return; }
    setBusy(true); setMessage('저장 중이에요…');
    try {
      const products = form.products.map(menuPayload);
      const settings = {
        ...(creating && roomId === 'gym' ? { creationKey } : {}),
        ...(creating ? {} : { id: booth.id }), name: form.name.trim(), category: form.category, shortcutUrl: form.shortcutUrl.trim(), description: form.description.trim(),
        products, acceptIssuedQr: form.acceptIssuedQr,
        // 휴식 상태는 부스 카드의 휴식 버튼으로만 바꾼다. 저장할 때는 지금 값을 그대로 보낸다.
        breakActive: booth.breakActive === true,
        floor: Number(floorText), roomId, visible: form.visible,
        ...(admin ? { bingoSpot: form.bingoSpot } : {}),
      };
      const result = await call('saveFestivalBooth', settings, { limitedUseAppCheckTokens: true });
      setMessage('저장했어요.');
      if (result?.productIds) {
        settings.products = products.map((p,i) => ({ ...p, productId: result.productIds[i] }));
        set({ products: form.products.map((p,i) => ({ ...p, productId: result.productIds[i] })) });
      }
      onSaved(creating ? result?.boothId : null, settings);
    } catch (error) { setMessage(friendlyError(error)); } finally { setBusy(false); }
  }
  return (
    <form className="bm-panel bm-form" onSubmit={save} inert={busy}>
      <div className="bm-card">
        <h3>지도에서 이렇게 보여요</h3>
        <div className="bm-preview">
          <b>{form.name || '부스 이름'}</b>
          <small>{[floorText && `${floorText}층`, roomName(rooms, { roomId, floor: Number(floorText) }), form.category].filter(Boolean).join(' · ')}</small>
          {form.description && <p>{form.description}</p>}
          {form.products.filter((p) => p.name).length > 0 && <ul>{form.products.filter((p) => p.name).map((p, i) => <li key={i}>{p.name} · {won(p.price)}</li>)}</ul>}
        </div>
      </div>
      <div className="bm-card">
        <h3>기본 정보</h3>
        <label className="bm-field">부스 이름<input required maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="bm-field">분류<select value={form.category} onChange={(e) => set({ category: e.target.value })}>{categoryOptions.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="bm-field">소개<textarea maxLength={500} rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} /></label>
        <label className="bm-field">부스 살펴보기 URL <small>(선택)</small><input type="url" inputMode="url" maxLength={2048} placeholder="https://" value={form.shortcutUrl} onChange={(e) => set({ shortcutUrl: e.target.value })} /></label>
      </div>
      <div className="bm-card">
        <h3>메뉴 <small>{form.products.length}개</small></h3>
        <div className="bm-menus">
          {form.products.map((p, index) => (
            <MenuEditor key={index} menu={p} index={index} open={openMenu === index}
              onToggle={() => setOpenMenu(openMenu === index ? -1 : index)}
              onChange={(patch) => setProduct(index, patch)}
              onDelete={() => { set({ products: form.products.filter((_, i) => i !== index) }); setOpenMenu(-1); }} />
          ))}
        </div>
        <button type="button" className="plain bm-btn bm-btn--add bm-btn--block" disabled={form.products.length >= 30}
          onClick={() => { set({ products: [...form.products, menuForm({})] }); setOpenMenu(form.products.length); }}>+ 메뉴 추가</button>
      </div>
      <div className="bm-card">
        <h3>예약·결제 설정</h3>
        <label className="bm-switch">
          <span><b>먼저 발급한 QR 받기</b><small>휴식 전에 발급한 QR을 허용합니다. 품절 상품은 결제할 수 없습니다.</small></span>
          <input type="checkbox" role="switch" checked={form.acceptIssuedQr} onChange={(e) => set({ acceptIssuedQr: e.target.checked })} />
        </label>
      </div>
      {(admin || councilAdmin) && (
        <div className="bm-card bm-card--admin">
          <h3>위치·지도 공개 설정</h3>
          {admin ? <LocationSearch options={locationOptions(rooms)} value={form.room} disabled={busy} onPick={room => set({room})} /> :
          <label className="bm-field">위치<select required={!['council-photo','council-keyring'].includes(booth.id)} value={form.room} onChange={(e) => set({ room: e.target.value })}>
            <option value="" disabled>장소를 고르세요</option>
            {rooms.map((r) => <option key={`${r.floor}:${r.id}`} value={`${r.floor}:${r.id}`}>{r.floor}층 {r.name}</option>)}
          </select></label>}
          {creating && roomId === 'gym' && <p className="bm-sub">체육관에서는 동아리마다 새 부스를 등록하세요. 지도에 각각의 부스 이름이 표시됩니다.</p>}
          <label className="bm-switch">
            <span><b>지도에 공개</b><small>끄면 손님 지도와 목록에서 숨겨요</small></span>
            <input type="checkbox" role="switch" checked={form.visible} onChange={(e) => set({ visible: e.target.checked })} />
          </label>
          {admin && <><label className="bm-field">빙고 칸<select value={form.bingoSpot} onChange={(e) => set({ bingoSpot: e.target.value })}>
            <option value="">지정 안 함</option>
            {BINGO_SPOT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <p className="bm-sub">이 부스에서 결제하면 고른 빙고 칸이 채워져요. 칸마다 한 곳만 지정돼요.</p>
          <a className="bm-inline-link" href={base + 'admin.html#booths'}>부스 담당자 지정 ›</a></>}
        </div>
      )}
      {message && <p className="bm-message" role="status">{message}</p>}
      <div className="bm-savebar"><button type="submit" className="plain bm-btn bm-btn--primary bm-btn--block" disabled={busy}>{creating ? '부스 등록' : '저장'}</button></div>
    </form>
  );
}

function SalesTab({ boothId, requests, revision, readOnly }) {
  const [sales, setSales] = useState(null);
  const until=sales?.rows.reduce((last,row)=>Math.max(last,refundDeadline(row)),0) ?? 0;
  const now=useServerTimer(until>0,until);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useActionProgress(busy, "환불 요청을 처리하고 있어요");
  const [pages,setPages] = useState([null]);
  const after = pages.at(-1);
  const sequence = useRef(0);
  async function load() {
    if (boothId==='council') return;
    const token = ++sequence.current;
    const data = await desk('sales',{boothId,after});
    if (sequence.current === token) setSales(data);
  }
  useEffect(()=>{ setSales(null); load().catch(error=>setMessage(friendlyError(error)));
    return ()=>{ sequence.current++; };
  },[boothId,after,revision]);
  async function refund(row, decline=false) {
    if (busy || !window.confirm(decline ? '환불 요청을 거절할까요?' : won(row.amount)+' 결제를 환불할까요?')) return;
    setBusy(true); setMessage('');
    try {
      const result = await desk(decline?'declineRefund':'refund',{boothId,saleId:row.id});
      setMessage(({queued:'승인 요청이 저장됐습니다. 자동 재시도 후 거래 내역에서 결과를 확인하세요.',processing:'승인했습니다. 거래 내역에서 최종 결과를 확인하세요.',already_refunded:'이미 환불된 결제입니다.',declined:'요청을 거절했어요.',refunded:'환불했어요.'})[result.status]);
      await load();
    } catch(error) {setMessage(friendlyError(error));} finally {setBusy(false);}
  }
  const refundList = requests.length>0 && <section><h3>환불 요청</h3><ul className="bm-sales">{requests.map(r=><li key={r.id}>
    <span>{r.studentId || '학번 없음'} · {r.memo} · {won(r.amount)}</span>
    {r.queued ? <small>승인 처리 중</small> : <><button disabled={busy} onClick={()=>refund(r)}>승인</button><button disabled={busy} onClick={()=>refund(r,true)}>거절</button></>}
  </li>)}</ul></section>;
  if (boothId==='council') return <div className="bm-card">
    {refundList || <p>처리할 환불 요청이 없습니다.</p>}
    {message && <p role="status">{message}</p>}
  </div>;
  const typeText = {payment:'결제', refund:'환불', cancellation:'결제 취소', reservation_payment:'예약 결제'};
  const reversed = type => type==='refund' || type==='cancellation';
  return (
    <div className="bm-panel">
      <div className="bm-card bm-total">
        <small>순매출 (부스 계좌 잔액)</small>
        <strong>{sales ? won(sales.balance) : '…'}</strong>
        <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--sm" disabled={busy} onClick={() => withProgress("판매 내역을 불러오고 있어요", load).catch((error) => setMessage(friendlyError(error)))}>새로고침</button>
      </div>
      <div className="bm-card">
        {refundList}
        <h3>판매 내역 {sales && <small>총 결제 {sales.count}건 · 주문 상품 {sales.units ?? 0}개(환불 전)</small>}</h3>
        {sales === null ? <p className="bm-note">불러오는 중이에요…</p>
          : sales.rows.length === 0 ? <p className="bm-note">아직 판매 내역이 없어요.</p>
          : <ul className="bm-sales">
            {sales.rows.map((r) => {
              const {blocked,remaining}=refundWindow(r,r.refundStatus,now);
              const state=r.refundStatus==='queued'?'승인 처리 중':r.refundStatus==='declined'?'환불 거절':blocked || remaining || (r.refundStatus==='approved' ? '환불 완료' : r.refundStatus==='awaiting_consent' ? '요청 대기' : typeText[r.type] || r.type);
              return (
              <li key={r.id}>
                <span><b>{r.memo || typeText[r.type] || r.type}</b>
                  {r.reservationNo && <small>영수증 번호 {r.reservationNo}</small>}
                  <small>{r.donationNo && r.donationNo+' · '}{r.studentId || '학번 없음'} · {r.nonRefundable?'기부 · 환불 불가':state}</small>
                </span>
                <strong className={reversed(r.type) ? 'minus' : ''}>{reversed(r.type) ? '−' : ''}{won(r.amount)}</strong>
                {!readOnly && r.type === 'payment' && !r.nonRefundable && !blocked && !r.refundStatus && <button type="button" className="plain bm-btn bm-btn--ghost bm-btn--sm" disabled={busy} onClick={() => refund(r)}>환불</button>}
              </li>
            );})}
          </ul>}
        {pages.length>1 && <button className="secondary" onClick={()=>setPages(p=>p.slice(0,-1))}>이전 15건</button>}
        {sales?.next && <button className="secondary" onClick={()=>setPages(p=>[...p,sales.next])}>다음 15건</button>}
      </div>
      {message && <p className="bm-message" role="status">{message}</p>}
    </div>
  );
}

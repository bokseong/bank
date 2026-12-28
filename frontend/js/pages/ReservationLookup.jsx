import { councilStaffRoles } from '../app/shared';
import { ReservationDetails, ReservationInfo } from "../components/ReservationDetails";
import "../../css/wait-tickets.css";
import {useQueueRefresh} from '../app/useQueueRefresh';
import { useActionProgress } from "../app/useActionProgress";
import { useEffect, useState } from 'react';
import {httpsCallable} from '../app/deviceCall';
import { WaitAlertPanel, alertSettings } from '../components/WaitAlerts';
import { functions } from '../firebase';
import { base } from '../app/shared';

const labels = {
  waiting: '대기', called: '호출', preparing: '준비 중', ready: '준비 완료',
  picked_up: '수령 완료', payment_pending: '결제 대기', cancelled: '취소',
  held: '보류', expired: '만료', no_show: '미수령',
};

// 시안 A(티켓형): 지금 가야 하는 예약 하나를 티켓으로 크게, 나머지는 한 줄씩.
const urgent = (row) => row.status === 'ready' || (row.ahead === 0 && !['held', 'payment_pending'].includes(row.status));
const rank = (row) => (urgent(row) ? 0 : row.status === 'held' ? 2 : 1);
const rowKey = (row, index) => JSON.stringify([row.boothId, row.id || index]);
const boothName = (row) => (row.boothId === 'council' ? '학생회 먹거리 부스' : row.booth);
const numberText = (row, scope) => {
  if (row.reservationNo) return row.reservationNo;
  const booth = row.boothId || scope;
  // For pre-migration booth tickets only the numeric queue order is stored.
  if (booth && booth !== 'council' && Number.isSafeInteger(row.number)) return booth+'-'+String(row.number).padStart(4,'0');
  return row.number;
};

// 줄을 펼치면 보이는 안내 문구. 화면이 읽는 사람에게 다음 할 일을 말해 준다.
function waitText(row) {
  const council = row.boothId === 'council';
  if (row.status === 'held') return '보류 중입니다. 부스 담당자에게 문의하세요.';
  if (urgent(row)) return council ? '내 차례입니다. 학생회 먹거리 부스에서 수령해 주세요.' : row.status === 'ready' ? '준비됐어요. 부스에서 번호를 보여 주세요.' : '내 차례입니다. 부스로 와서 번호를 보여 주세요.';
  if (row.ahead === 1) return '앞에 1팀 남았습니다. 수령을 준비해 주세요.';
  return `앞에 ${row.ahead}팀이 있습니다.`;
}

function Badge({ row }) {
  if (row.status === 'held') return <span className="wt-badge wt-badge--held"><b>보류</b></span>;
  if (urgent(row)) return <span className="wt-badge wt-badge--now"><small>{row.status === 'ready' ? '준비' : '지금'}</small><b>{row.status === 'ready' ? '완료' : '차례'}</b></span>;
  return <span className="wt-badge"><small>앞에</small><b>{row.ahead}팀</b></span>;
}

// 한 줄: 누르면 안내 문구, 취소, 이 부스 알림 설정이 펼쳐진다.
function WaitRow({ row, children }) {
  const sub = [(row.reservationNo || row.number) && '예약 '+numberText(row), row.menu, row.location].filter(Boolean).join(' · ');
  return <li><details className="wt-row">
    <summary><Badge row={row}/><span className="wt-row__body"><b>{boothName(row)}</b><small>{sub}</small></span>
      <svg className="wt-row__chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
    </summary>
    <div className="wt-row__more"><ReservationInfo row={row}/><p>{waitText(row)}</p>{children}</div>
  </details></li>;
}

export function CouncilWaits({ rows }) {
  return <section className="wt-group" aria-label="학생회 먹거리 부스 대기 알림">
    <ul className="wt-list" aria-live="polite">{rows.map(row => <WaitRow key={row.id} row={{ ...row, boothId: 'council' }}/>)}</ul>
  </section>;
}

export function ReservationLookup({ profile }) {
  const managerBooth = profile.boothSession?.boothId;
  const workBooth = councilStaffRoles.includes(profile.role) && 'council';
  const [scope, setScope] = useState(managerBooth || '');
  const [revision, setRevision] = useState(0);
  const [alerts,setAlerts] = useState(null);
  const [alertError,setAlertError] = useState(false);
  const personal = !scope && !managerBooth;
  useEffect(() => {
    if (!personal) return;
    let current = true;
    alertSettings({action:'read'}).then(data=>{if(current){setAlerts(data);setAlertError(false);}})
      .catch(()=>{if(current)setAlertError(true);});
    return ()=>{current=false;};
  },[personal, revision]);
  const saveSettings = settings => setAlerts(current => ({...current,settings}));
  const [choices, setChoices] = useState([]);
  const [updating,setUpdating] = useState(false);
  const [updateError,setUpdateError] = useState('');
  async function advance(row, next = row.next, action = 'advance') {
    if (updating) return;
    setUpdating(true);
    setUpdateError('');
    try {
      await httpsCallable(functions,'festivalDesk')({action,boothId:row.boothId || scope,rowId:row.id,next});
    } catch (error) {
      setUpdateError(error.message || '예약 상태를 변경하지 못했습니다.');
    } finally {
      setRevision(value => value + 1);
      setUpdating(false);
    }
  }
  const [choiceError, setChoiceError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!['admin1',...councilStaffRoles].includes(profile.role)) return;
    let current = true;
    httpsCallable(functions, 'festivalDesk')({ action: 'choices' }).then(({ data }) => {
      if (current) { setChoices(data.booths.filter(b=>b.id!=='council-donate')); setChoiceError(''); }
    }).catch(() => { if (current) setChoiceError('부스 목록을 불러오지 못했습니다. 새로고침해 주세요.'); });
    return () => { current = false; };
  }, [profile.role]);

  const sync=useQueueRefresh({scope,uid:profile.id,revision,load:async live=>{
    const request=scope?{action:'queue',boothId:scope}:{action:'own'};
    try{
      const {data}=await httpsCallable(functions,'festivalDesk')(request);
      if(live())setResult({scope,revision,rows:scope ? data.rows : data.rows.map(row => ({...row, name:row.name || profile.name || "본인"}))});
      return data.rows.some(row=>!['picked_up','cancelled','no_show'].includes(row.status));
    }catch(error){
      if(live())setResult({scope,revision,error:'예약을 조회하지 못했습니다. 권한과 연결 상태를 확인해 주세요.'});
      throw error;
    }
  }});

  const current = result?.scope === scope && result.revision === revision ? result : null;
  useActionProgress((!current && !sync.stale) || updating, updating ? "예약 상태를 변경하고 있어요" : "대기 현황을 불러오고 있어요");
  const council = personal ? current?.rows?.filter(row => row.boothId === 'council') || [] : [];
  const completed = personal ? current?.rows?.filter(row => row.status === 'picked_up') || [] : [];
  const otherRows = personal ? current?.rows?.filter(row => row.boothId !== 'council' && row.status !== 'picked_up') : current?.rows;
  const managingQueue = managerBooth || (['admin1',...councilStaffRoles].includes(profile.role) && scope && scope !== 'council');
  const visibleRows = managingQueue && otherRows
    ? [...otherRows.filter(row => row.next), ...otherRows.filter(row => !row.next)]
    : otherRows;
  const scopePicker = (workBooth || profile.role === 'admin1') && <label className={personal ? 'wt-scope' : undefined}>조회 대상
      <select value={scope} onChange={event => setScope(event.target.value)}>
        <option value="">내 예약</option>
        {workBooth && <option value={workBooth}>학생회 먹거리 부스</option>}
        {profile.role === 'admin1' && <option value="council">학생회 먹거리 부스</option>}
        {choices.map(booth => <option key={booth.id} value={booth.id}>{booth.name}</option>)}
      </select>
    </label>;
  if (personal) {
    const lines = [...council, ...(otherRows || [])];
    const pending = lines.filter(row => row.status === 'payment_pending');
    const queue = lines.filter(row => row.status !== 'payment_pending').sort((a, b) => rank(a) - rank(b) || (a.ahead ?? 99) - (b.ahead ?? 99));
    const hero = queue.find(urgent);
    const rest = queue.filter(row => row !== hero);
    // 알림 설정에는 기다리는 부스를 한 번씩만 보여 준다(같은 부스 예약이 여러 개여도 설정은 부스 단위).
    const byBooth = new Map();
    for (const row of queue) {
      if (!byBooth.has(row.boothId)) byBooth.set(row.boothId, {...row, name:boothName(row)});
    }
    const alertBooths = [...byBooth.values()];
    const extras = (row) => <>
      {row.free && <button type="button" className="plain wt-btn wt-btn--ghost" disabled={updating} onClick={()=>advance(row,null,'cancelFree')}>무료 예약 취소</button>}
    </>;
    return <section className="wt">
      <h1 className="wt-title">내 대기 현황</h1>
      {scopePicker}
    {sync.text && <p className="hint" role="status">{sync.text}</p>}
      <div className="wt-bar">
        <p role="status">{!current ? '예약을 불러오는 중입니다.' : current.error ? '조회하지 못했어요' : <>지금 기다리는 곳 <b>{alertBooths.length}곳</b> · 변경 시 자동 갱신</>}</p>
        <button type="button" className="plain wt-refresh" onClick={() => setRevision(value => value + 1)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg>새로고침
        </button>
      </div>
      {updateError && <p className="wt-message" role="alert">{updateError}</p>}
      {choiceError && <p className="wt-message" role="alert">{choiceError}</p>}
      {current?.error && <p className="wt-message" role="alert">{current.error}</p>}

      {hero && <details key={rowKey(hero, 0)} className="wt-ticket" aria-live="polite">
        <summary>
        <div className="wt-ticket__top">
          <div className="wt-ticket__meta"><span className="wt-ticket__tag">지금 가세요</span>{hero.location && <span>{hero.location}</span>}</div>
          <strong className="wt-ticket__booth">{boothName(hero)}</strong>
          <span className="wt-ticket__big">{hero.status === 'ready' ? '준비 완료' : '내 차례'}</span>
          <p>{waitText(hero)}</p>
        </div>
        <div className="wt-ticket__stub">
          <span><small>예약 번호</small><b>{numberText(hero)}</b></span>
          {hero.menu && <span className="wt-ticket__menu">{hero.menu}</span>}
        </div>
        </summary>
        <div className="wt-ticket__more"><div><ReservationInfo row={hero}/>{hero.free && extras(hero)}</div></div>
      </details>}

      {pending.map((row, index) => <section key={rowKey(row, index)} className="wt-pay">
        <ReservationDetails row={row}><b>결제를 마쳐야 예약돼요</b><small>{[row.booth, row.menu].filter(Boolean).join(' · ')}</small></ReservationDetails>
        <div>
          <a className="wt-btn wt-btn--primary" href={base+'payment.html?'+new URLSearchParams({orderId:row.id,shopId:row.shopId})}>예약 결제하기</a>
          <button type="button" className="plain wt-btn wt-btn--danger" disabled={updating} onClick={()=>advance(row,null,'cancelPending')}>취소</button>
        </div>
      </section>)}

      {rest.length > 0 && <section className="wt-group"><h2>{hero ? '기다리는 중' : '체험 대기 중인 부스'}</h2>
        <ul className="wt-list">{rest.map((row, index) => <WaitRow key={rowKey(row, index)} row={row}>{extras(row)}</WaitRow>)}</ul>
      </section>}

      {current && !current.error && !lines.length && <div className="wt-empty"><b>기다리는 예약이 없어요</b><span>부스 지도에서 체험을 예약하면 여기에서 내 차례를 볼 수 있어요.</span><a className="wt-btn wt-btn--primary" href={base + 'festival/'}>부스 지도 보기</a></div>}

      {completed.length > 0 && <section className="wt-group"><h2>오늘 받은 것</h2><ul className="wt-done">{completed.map(row =>
        <li key={JSON.stringify([row.boothId,row.id])}><ReservationDetails row={row}><b>{row.booth}</b><span>{numberText(row, scope)} · 수령 완료</span>{row.menu}</ReservationDetails></li>
      )}</ul></section>}

      <section className="wt-group" aria-label="차례 알림"><h2>차례 알림</h2>
        {alerts && <WaitAlertPanel uid={profile.id} config={alerts} onSave={saveSettings} booths={alertBooths}/>}
        {alertError && <p className="wt-message" role="alert">알림 설정을 불러오지 못했습니다. 새로고침해 주세요.</p>}
        {!alerts && !alertError && <p className="wt-tip"><strong>아이폰·아이패드 알림 안내</strong> · 홈 화면에 추가한 아이콘으로 열어야 알림이 와요. <a href={base + 'download.html'}>PWA 다운로드 페이지 바로가기</a></p>}
      </section>
    </section>;
  }
  return <section className={managerBooth ? "panel shop-home shop-reservations" : "panel"}>
    <h1>{managerBooth ? '부스 예약' : '내 대기 현황'}</h1>
    {scopePicker}
    {sync.text && <p className="hint" role="status">{sync.text}</p>}
    {['admin1',...councilStaffRoles].includes(profile.role) && !managerBooth && scope &&
      <a className="bm-inline-link" href={base + 'booth-management.html?booth=' + encodeURIComponent(scope)}>이 부스 운영 설정 ›</a>}
    <button className="secondary" onClick={() => setRevision(value => value + 1)}>새로고침</button>
    {updateError && <p role="alert">{updateError}</p>}
    {choiceError && <p role="alert">{choiceError}</p>}
    {council.length > 0 && <CouncilWaits rows={council}/>}
    {!managerBooth && (!council.length || otherRows?.length > 0) && <h2>{scope ? '부스 예약 명단' : '체험 대기 중인 부스'}</h2>}
    {managingQueue && otherRows?.some(row => row.next) && <p>대기 중인 앞 10팀은 순서와 관계없이 선택해 처리할 수 있습니다.</p>}
    {!current ? <p role="status">예약을 불러오는 중입니다.</p>
      : current.error ? <p role="alert">{current.error}</p>
      : !council.length && !otherRows?.length ? <p>현재 대기 중인 팀이 없습니다.</p>
      : !otherRows.length ? null : <ul className="order-list">{visibleRows.map((row, index) => <li key={JSON.stringify([row.boothId,row.id || index])}>
        <ReservationDetails row={row}><strong>{row.booth || row.name}</strong> · {numberText(row, scope)} · {row.status === 'preparing' && row.boothId !== 'council' && scope !== 'council' ? '예약 준비 중' : labels[row.status] || row.status}
        {row.menu && <> · {row.menu}</>}</ReservationDetails>
        {scope && scope !== 'council' && row.next && <button disabled={updating} onClick={()=>advance(row)}>{labels[row.next]} 처리</button>}
        {scope && row.alternatives?.map(next=><button key={next} disabled={updating} onClick={()=>advance(row,next)}>{labels[next]} 처리</button>)}
      </li>)}</ul>}
    {completed.length > 0 && <section><h2>수령 완료</h2><ul>{completed.map(row =>
      <li key={JSON.stringify([row.boothId,row.id])}><ReservationDetails row={row}>{row.booth} · {numberText(row, scope)} · 수령 완료 · {row.menu}</ReservationDetails></li>
    )}</ul></section>}
  </section>;
}

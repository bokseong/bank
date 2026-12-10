import { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { WaitAlerts, alertSettings } from '../components/WaitAlerts';
import { functions } from '../firebase';
import { base } from '../app/shared';

const labels = {
  waiting: '대기', called: '호출', preparing: '준비 중', ready: '준비 완료',
  picked_up: '수령 완료', payment_pending: '결제 대기', cancelled: '취소',
  held: '보류', expired: '만료', no_show: '미수령',
};

// 대기 카드 한 장의 큰 상태 문구. 순서가 다가올수록 눈에 띄는 색을 쓴다.
function waitState(row, council = false) {
  if (row.status === 'payment_pending') return { tone: 'pay', big: '결제 대기', text: '결제를 마쳐야 예약이 확정돼요.' };
  if (row.status === 'held') return { tone: 'held', big: '보류', text: '보류 중입니다. 부스 담당자에게 문의하세요.' };
  if (row.status === 'ready') return { tone: 'now', big: '준비 완료', text: council ? '내 차례입니다. 학생회 부스에서 수령해 주세요.' : '부스에서 수령해 주세요.' };
  if (row.ahead === 0) return { tone: 'now', big: '내 차례', text: council ? '내 차례입니다. 학생회 부스에서 수령해 주세요.' : '내 차례입니다. 부스로 와 주세요.' };
  if (row.ahead === 1) return { tone: 'soon', big: '앞에 1팀', text: '앞에 1팀 남았습니다. 수령을 준비해 주세요.' };
  return { tone: 'wait', big: `앞에 ${row.ahead}팀`, text: `앞에 ${row.ahead}팀이 있습니다.` };
}

function WaitCard({ row, council = false, children }) {
  const state = waitState(row, council);
  return <li className={`wt-card wt-card--${state.tone}`}>
    <div className="wt-card__head">
      <span className="wt-card__booth"><b>{council ? '학생회 부스' : row.booth}</b>{row.location && <small>{row.location}</small>}</span>
      {row.number ? <span className="wt-card__no">{council ? `예약 ${row.number}` : `${row.number}번`}</span> : null}
    </div>
    <div className="wt-card__state"><strong>{state.big}</strong><p>{state.text}</p></div>
    {row.menu && <p className="wt-card__menu">{row.menu}</p>}
    {children}
  </li>;
}

export function CouncilWaits({ rows, alerts, onSave }) {
  return <section className="wt-group" aria-label="학생회 부스 대기 알림">
    <ul className="wt-list" aria-live="polite">{rows.map(row => <WaitCard key={row.id} row={row} council />)}</ul>
    {alerts && <details className="wt-alert"><summary>🔔 학생회 부스 알림 설정</summary><WaitAlerts boothId="council" config={alerts} onSave={onSave}/></details>}
  </section>;
}

export function ReservationLookup({ profile }) {
  const managerBooth = profile.boothSession?.boothId;
  const workBooth = profile.role === 'field_admin' && profile.workBooth;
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
    if (profile.role !== 'admin1') return;
    let current = true;
    httpsCallable(functions, 'festivalDesk')({ action: 'choices' }).then(({ data }) => {
      if (current) { setChoices(data.booths); setChoiceError(''); }
    }).catch(() => { if (current) setChoiceError('부스 목록을 불러오지 못했습니다. 새로고침해 주세요.'); });
    return () => { current = false; };
  }, [profile.role, revision]);

  useEffect(() => {
    let current = true;
    const request = scope ? { action: 'queue', boothId: scope } : { action: 'own' };
    let inFlight = false;
    function refresh() {
      if (inFlight) return;
      inFlight = true;
      httpsCallable(functions, 'festivalDesk')(request).then(({ data }) => {
        if (current) setResult({ scope, revision, rows: data.rows });
      }).catch(() => {
        if (current) setResult({ scope, revision, error: '예약을 조회하지 못했습니다. 권한과 연결 상태를 확인해 주세요.' });
      }).finally(()=>{inFlight=false;});
    }
    refresh();
    const timer=setInterval(()=>{if (!document.hidden) refresh();},30000);
    return () => { current = false; clearInterval(timer); };
  }, [scope, revision]);

  const current = result?.scope === scope && result.revision === revision ? result : null;
  const council = personal ? current?.rows?.filter(row => row.boothId === 'council') || [] : [];
  const completed = personal ? current?.rows?.filter(row => row.status === 'picked_up') || [] : [];
  const otherRows = personal ? current?.rows?.filter(row => row.boothId !== 'council' && row.status !== 'picked_up') : current?.rows;
  const visibleRows = managerBooth && otherRows
    ? [...otherRows.filter(row => row.next), ...otherRows.filter(row => !row.next)]
    : otherRows;
  const scopePicker = (workBooth || profile.role === 'admin1') && <label className={personal ? 'wt-scope' : undefined}>조회 대상
      <select value={scope} onChange={event => setScope(event.target.value)}>
        <option value="">내 예약</option>
        {workBooth && <option value={workBooth}>현재 근무 부스</option>}
        {profile.role === 'admin1' && <option value="council">학생회 부스</option>}
        {choices.map(booth => <option key={booth.id} value={booth.id}>{booth.name}</option>)}
      </select>
    </label>;
  if (personal) {
    const waiting = otherRows || [];
    return <section className="wt">
      <h1 className="wt-title">내 대기 현황</h1>
      {scopePicker}
      <div className="wt-bar">
        <span>{!current ? '불러오는 중이에요' : current.error ? '조회하지 못했어요' : `기다리는 예약 ${council.length + waiting.length}건`}<small>30초마다 자동으로 새로고침해요</small></span>
        <button type="button" className="plain wt-btn wt-btn--ghost" onClick={() => setRevision(value => value + 1)}>새로고침</button>
      </div>
      {updateError && <p className="wt-message" role="alert">{updateError}</p>}
      {choiceError && <p className="wt-message" role="alert">{choiceError}</p>}
      {current?.error && <p className="wt-message" role="alert">{current.error}</p>}
      {council.length > 0 && <CouncilWaits rows={council} alerts={alerts} onSave={saveSettings}/>}
      {(!council.length || waiting.length > 0) && <section className="wt-group">
        <h2>체험 대기 중인 부스</h2>
        {!current ? <p className="wt-empty" role="status">예약을 불러오는 중입니다.</p>
          : current.error ? null
          : !waiting.length ? <div className="wt-empty"><b>기다리는 예약이 없어요</b><span>부스 지도에서 체험을 예약하면 여기에서 내 차례를 볼 수 있어요.</span><a className="wt-btn wt-btn--primary" href={base + 'festival/'}>부스 지도 보기</a></div>
          : <ul className="wt-list">{waiting.map((row, index) => <WaitCard key={JSON.stringify([row.boothId,row.id || index])} row={row}>
            {row.batchSize > 1 && <p className="wt-card__note">한 번에 {row.batchSize}팀 입장 · 알림을 켜면 앞에 {row.batchSize}팀 남았을 때 알려드려요.</p>}
            {(row.status === 'payment_pending' || row.free) && <div className="wt-card__actions">
              {row.status === 'payment_pending' && <a className="wt-btn wt-btn--primary" href={base+'payment.html?'+new URLSearchParams({orderId:row.id,shopId:row.shopId})}>예약 결제하기</a>}
              {row.status === 'payment_pending' && <button type="button" className="plain wt-btn wt-btn--ghost" disabled={updating} onClick={()=>advance(row,null,'cancelPending')}>미결제 예약 취소</button>}
              {row.free && <button type="button" className="plain wt-btn wt-btn--ghost" disabled={updating} onClick={()=>advance(row,null,'cancelFree')}>무료 예약 취소</button>}
            </div>}
            {row.status !== 'payment_pending' && alerts && <details className="wt-alert"><summary>🔔 이 부스 알림 설정</summary><WaitAlerts boothId={row.boothId} config={alerts} onSave={saveSettings}/></details>}
          </WaitCard>)}</ul>}
      </section>}
      {completed.length > 0 && <section className="wt-group"><h2>수령 완료</h2><ul className="wt-done">{completed.map(row =>
        <li key={JSON.stringify([row.boothId,row.id])}><b>{row.booth}</b><span>{row.number}번 · 수령 완료</span></li>
      )}</ul></section>}
      <section className="wt-group wt-settings">
        <h2>알림</h2>
        {alerts && <details className="wt-alert"><summary>🔔 전체 푸시 알림 설정</summary><WaitAlerts config={alerts} onSave={saveSettings}/></details>}
        {alertError && <p className="wt-message" role="alert">알림 설정을 불러오지 못했습니다. 새로고침해 주세요.</p>}
        <p className="wt-tip">
          <strong>아이폰·아이패드 알림 안내</strong> · 푸시 알림을 받으려면 웹 앱(PWA)을 홈 화면에 추가하고, 추가한 아이콘으로 앱을 열어 알림을 허용하세요.{' '}
          <a href={base + 'download.html'}>PWA 다운로드 페이지 바로가기</a>
        </p>
      </section>
    </section>;
  }
  return <section className={managerBooth ? "panel shop-home shop-reservations" : "panel"}>
    <h1>{managerBooth ? '부스 예약' : '내 대기 현황'}</h1>
    {scopePicker}
    <button className="secondary" onClick={() => setRevision(value => value + 1)}>새로고침</button>
    {updateError && <p role="alert">{updateError}</p>}
    {choiceError && <p role="alert">{choiceError}</p>}
    {council.length > 0 && <CouncilWaits rows={council} alerts={alerts} onSave={saveSettings}/>}
    {!managerBooth && (!council.length || otherRows?.length > 0) && <h2>{scope ? '부스 예약 명단' : '체험 대기 중인 부스'}</h2>}
    {managerBooth && otherRows?.some(row => row.next) && <p>대기 중인 앞 10팀은 순서와 관계없이 선택해 처리할 수 있습니다.</p>}
    {!current ? <p role="status">예약을 불러오는 중입니다.</p>
      : current.error ? <p role="alert">{current.error}</p>
      : !council.length && !otherRows?.length ? <p>현재 대기 중인 팀이 없습니다.</p>
      : !otherRows.length ? null : <ul>{visibleRows.map((row, index) => <li key={JSON.stringify([row.boothId,row.id || index])}>
        <strong>{row.booth || row.name}</strong> · {row.number} · {row.status === 'preparing' && row.boothId !== 'council' && scope !== 'council' ? '예약 준비 중' : labels[row.status] || row.status}
        {row.menu && <> · {row.menu}</>}
        {scope && scope !== 'council' && row.next && <button disabled={updating} onClick={()=>advance(row)}>{labels[row.next]} 처리</button>}
        {scope && row.alternatives?.map(next=><button key={next} disabled={updating} onClick={()=>advance(row,next)}>{labels[next]} 처리</button>)}
      </li>)}</ul>}
    {completed.length > 0 && <section><h2>수령 완료</h2><ul>{completed.map(row =>
      <li key={JSON.stringify([row.boothId,row.id])}>{row.booth} · {row.number}번 · 수령 완료</li>
    )}</ul></section>}
  </section>;
}

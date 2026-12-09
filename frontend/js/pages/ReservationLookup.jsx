import { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { WaitAlerts, alertSettings, COUNCIL_ARRIVE_AHEAD } from '../components/WaitAlerts';
import { functions } from '../firebase';
import { base } from '../app/shared';

const labels = {
  waiting: '대기', called: '호출', preparing: '준비 중', ready: '준비 완료',
  picked_up: '수령 완료', payment_pending: '결제 대기', cancelled: '취소',
  held: '보류', expired: '만료', no_show: '미수령',
};

export function CouncilWaits({ rows, alerts, onSave }) {
  return <section aria-label="학생회 부스 대기 알림">
    <h2>학생회 부스 대기 알림</h2>
    <ul aria-live="polite">{rows.map(row => <li key={row.id}>
      <strong>예약 {row.number}</strong>{row.menu && <> · {row.menu}</>}
      <p>{row.ahead === 0 ? '내 차례입니다. 학생회 부스에서 수령해 주세요.'
        : row.ahead <= COUNCIL_ARRIVE_AHEAD ? `앞에 ${row.ahead}팀 남았습니다. 학생회 부스로 와서 기다려 주세요.`
        : `앞에 ${row.ahead}팀이 있습니다. 앞에 ${COUNCIL_ARRIVE_AHEAD}팀이 남으면 부스로 와 주세요.`}</p>
    </li>)}</ul>
    {alerts && <WaitAlerts boothId="council" config={alerts} onSave={onSave}/>}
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
  async function advance(row) {
    if (updating) return;
    setUpdating(true);
    setUpdateError('');
    try {
      await httpsCallable(functions,'festivalDesk')({action:'advance',boothId:managerBooth,rowId:row.id,next:row.next});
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
  return <section className={managerBooth ? "panel shop-home shop-reservations" : "panel"}>
    <h1>{managerBooth ? '부스 예약' : '내 대기 현황'}</h1>
    {personal && <p className="notice">
      <strong>아이폰·아이패드 알림 안내</strong> · 푸시 알림을 받으려면 웹 앱(PWA)을 홈 화면에 추가하고, 추가한 아이콘으로 앱을 열어 알림을 허용하세요.{' '}
      <a href={base + 'download.html'}>PWA 다운로드 페이지 바로가기</a>
    </p>}
    {personal && alerts && <WaitAlerts config={alerts} onSave={saveSettings}/>}
    {personal && alertError && <p role="alert">알림 설정을 불러오지 못했습니다. 새로고침해 주세요.</p>}
    {(workBooth || profile.role === 'admin1') && <label>조회 대상
      <select value={scope} onChange={event => setScope(event.target.value)}>
        <option value="">내 예약</option>
        {workBooth && <option value={workBooth}>현재 근무 부스</option>}
        {profile.role === 'admin1' && <option value="council">학생회 부스</option>}
        {choices.map(booth => <option key={booth.id} value={booth.id}>{booth.name}</option>)}
      </select>
    </label>}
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
        {managerBooth && row.next && <button disabled={updating} onClick={()=>advance(row)}>{labels[row.next]} 처리</button>}
        {personal && row.status === 'ready' && <p>부스에서 수령해 주세요.</p>}
        {personal && row.status !== 'ready' && <p>{row.ahead === 0 ? '내 차례입니다' : '앞에 '+row.ahead+'팀'}</p>}
        {personal && row.batchSize > 1 && <p>한 번에 {row.batchSize}팀 입장 · 알림을 켜면 앞에 {row.batchSize}팀 남았을 때 알려드려요.</p>}
        {personal && row.location && <p>{row.location}</p>}
        {personal && alerts && <WaitAlerts boothId={row.boothId} config={alerts} onSave={saveSettings}/>}
      </li>)}</ul>}
    {completed.length > 0 && <section><h2>수령 완료</h2><ul>{completed.map(row =>
      <li key={JSON.stringify([row.boothId,row.id])}>{row.booth} · {row.number}번 · 수령 완료</li>
    )}</ul></section>}
  </section>;
}

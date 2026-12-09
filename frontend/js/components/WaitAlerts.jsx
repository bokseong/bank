import { useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { storeWaitNotificationOwner } from '../app/waitNotificationOwner';
import { detectInstallEnvironment } from '../install';
import { auth, functions } from '../firebase';
import { base } from '../app/shared';

// 학생회 부스 예약자는 앞에 이만큼의 팀이 남으면 부스로 와서 기다린다(functions/wait-policy.js와 같은 값).
export const COUNCIL_ARRIVE_AHEAD = 10;

export const alertSettings = async data => (await httpsCallable(functions,'waitAlertSettings')(data)).data;

async function subscribe(publicKey) {
  const { ios, standalone } = detectInstallEnvironment();
  if (ios && !standalone) throw new Error('아이폰·아이패드에서는 홈 화면에 추가한 뒤 그 아이콘으로 열어 알림을 켜 주세요.');
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('로그인한 뒤 알림을 연결해 주세요.');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('이 브라우저에서는 푸시 알림을 지원하지 않습니다.');
  }
  if (await Notification.requestPermission() !== 'granted') throw new Error('브라우저 설정에서 알림을 허용해 주세요.');
  await navigator.serviceWorker.register(base+'sw.js',{scope:base});
  const worker=await navigator.serviceWorker.ready;
  const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  const existing=await worker.pushManager.getSubscription();
  const subscription=existing || await worker.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
  await storeWaitNotificationOwner(uid);
  return subscription.toJSON();
}

export function WaitAlerts({boothId, config, onSave}) {
  const {settings,publicKey}=config;
  const override=settings.booths?.[boothId];
  const enabled=override?.enabled ?? settings.enabled ?? false;
  const extra=override?.extra ?? settings.extra ?? [];
  const [number,setNumber]=useState('');
  const [busy,setBusy]=useState(false), [message,setMessage]=useState('');
  async function save(nextEnabled,nextExtra,inherit=false) {
    if (busy) return;
    setBusy(true);setMessage('');
    try {
      const subscription=nextEnabled ? await subscribe(publicKey) : null;
      const result=await alertSettings({action:'save',boothId,enabled:nextEnabled,extra:nextExtra,inherit,subscription});
      onSave(result.settings);setNumber('');
    } catch(error) {setMessage(error.message);}
    finally {setBusy(false);}
  }
  function add() {
    const n=Number(number);
    if (!Number.isSafeInteger(n) || n<2) {setMessage('2 이상의 팀 수를 입력하세요.');return;}
    if (extra.includes(n)) {setMessage('이미 등록한 시점입니다.');return;}
    void save(enabled,[...extra,n]);
  }
  return <fieldset disabled={busy}><legend>{boothId==='council'?'학생회 대기 푸시 알림':boothId?'이 부스 알림':'전체 푸시 알림'}</legend>
    <button type="button" className={enabled?'secondary':''} aria-pressed={enabled}
      onClick={()=>save(!enabled,extra)}>{enabled?'알림 끄기':'알림 켜기'}</button>
    {enabled && (!boothId || !settings.enabled) && <button type="button" className="secondary" onClick={()=>save(true,extra)}>이 기기 알림 연결</button>}
    {boothId && override && <button type="button" className="secondary"
      onClick={()=>save(Boolean(settings.enabled),settings.extra || [],true)}>전체 설정 따르기</button>}
    <p>기본 알림 · {boothId==='council' && `앞에 ${COUNCIL_ARRIVE_AHEAD}팀 남을 때(부스로 와서 대기), `}앞에 1팀 남을 때, 내 차례가 될 때</p>
    {extra.map(n=><button type="button" className="secondary" key={n} aria-label={n+'팀 전 알림 삭제'}
      onClick={()=>save(enabled,extra.filter(value=>value!==n))}>{n}팀 전 ×</button>)}
    <label>추가 알림을 받을 앞 팀 수<input type="number" min="2" step="1" value={number}
      onChange={e=>setNumber(e.target.value)}/></label>
    <button type="button" className="secondary" onClick={add}>시점 추가</button>
    {message && <p role="status">{message}</p>}
  </fieldset>;
}

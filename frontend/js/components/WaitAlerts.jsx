import { useEffect, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { httpsCallable } from 'firebase/functions';
import { storeWaitNotificationOwner } from '../app/waitNotificationOwner';
import { detectInstallEnvironment } from '../install';
import { auth, functions } from '../firebase';
import { base } from '../app/shared';

export const alertSettings = async data => (await httpsCallable(functions,'waitAlertSettings')(data)).data;

async function subscribe(publicKey, askPermission = true) {
  const { ios, standalone } = detectInstallEnvironment();
  if (ios && !standalone) throw new Error('아이폰·아이패드에서는 홈 화면에 추가한 뒤 그 아이콘으로 열어 알림을 켜 주세요.');
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('로그인한 뒤 알림을 연결해 주세요.');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('이 브라우저에서는 푸시 알림을 지원하지 않습니다.');
  }
  if (Notification.permission === 'denied') throw new Error('이 사이트의 알림이 차단되어 있습니다.');
  if (!publicKey) throw new Error('이 환경에서는 기기 알림을 연결할 수 없습니다.');
  if (Notification.permission !== 'granted' && (!askPermission || await Notification.requestPermission() !== 'granted')) {
    throw new Error('알림을 허용하지 않았습니다. 버튼을 눌러 다시 시도할 수 있습니다.');
  }
  await navigator.serviceWorker.register(base+'sw.js',{scope:base});
  const worker=await navigator.serviceWorker.ready;
  const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  const existing=await worker.pushManager.getSubscription();
  const subscription=existing || await worker.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
  await storeWaitNotificationOwner(uid);
  return subscription.toJSON();
}

const notificationGuides = [
  {
    id: 'chrome', title: 'Android · Chrome',
    web: '축제은행 탭에서 알림을 켤 수 있습니다. 차단했다면 더보기(⋮) → 사이트 관리 → 권한 → 알림에서 ‘허용’을 선택하세요.',
    pwa: 'Chrome 메뉴에서 축제은행을 설치한 뒤 홈 화면 아이콘으로 여세요. 차단했다면 같은 주소를 Chrome에서 열어 사이트 권한을 확인하세요. 휴대폰의 앱 알림 설정에서도 축제은행 또는 Chrome의 알림을 켜 주세요.',
  },
  {
    id: 'ios', title: 'iPhone·iPad · Safari 또는 Chrome',
    web: 'iOS·iPadOS 16.4 이상에서 축제은행을 열고 공유 → 홈 화면에 추가를 누르세요. ‘웹 앱으로 열기’가 보이면 켜 주세요. 대기 알림은 홈 화면 아이콘으로 열어야 받을 수 있습니다.',
    pwa: '홈 화면의 축제은행 아이콘으로 열고 알림을 허용하세요. 이미 차단했다면 기기 설정 → 알림에서 홈 화면에 추가한 앱 이름을 선택하고 ‘알림 허용’을 켜 주세요.',
  },
  {
    id: 'samsung', title: 'Android · 삼성 인터넷',
    web: '삼성 인터넷에서 축제은행을 열고 알림을 허용하세요. 차단했다면 삼성 인터넷 설정에서 사이트 알림을 찾아 축제은행 주소의 알림을 허용하세요.',
    pwa: '삼성 인터넷에서 홈 화면에 추가한 축제은행을 열고 알림을 켜세요. 알림이 오지 않으면 삼성 인터넷의 사이트 알림과 휴대폰의 앱 알림 설정을 함께 확인하세요.',
  },
  {
    id: 'naver', title: '네이버 앱에서 연 링크',
    web: '알림 버튼이 없거나 권한 요청이 뜨지 않으면 축제은행 주소를 복사하세요. Android에서는 Chrome이나 삼성 인터넷에, iPhone·iPad에서는 Safari에 붙여 넣어 여세요.',
    pwa: '옮겨 연 브라우저에서 축제은행을 홈 화면에 추가한 뒤, 그 아이콘으로 열어 알림을 켜세요. 이후에는 설치에 사용한 브라우저의 안내를 따르세요.',
  },
];

function PermissionHelp({dialog}) {
  const { ios, android, standalone } = typeof window === 'undefined' ? {} : detectInstallEnvironment();
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  let currentGuide;
  if (!standalone && /\bNAVER[(\/]/i.test(ua)) currentGuide = 'naver';
  else if (ios) currentGuide = 'ios';
  else if (android && /SamsungBrowser\//i.test(ua)) currentGuide = 'samsung';
  else if (android && /Chrome\//i.test(ua)) currentGuide = 'chrome';
  return <dialog ref={dialog} aria-label="알림 권한 설정 방법">
    <h3>알림 권한 설정 방법</h3>
    {notificationGuides.map(({id, title, web, pwa}) => <details key={id} open={id === currentGuide}>
      <summary>{title}</summary>
      <p><strong>웹으로 열었을 때</strong><br/>{web}</p>
      <p><strong>홈 화면 앱(PWA)으로 열었을 때</strong><br/>{pwa}</p>
    </details>)}
    {!ios && !android && <p>PC에서는 브라우저의 사이트 설정에서 축제은행 알림을 허용해 주세요.</p>}
    <p>설정을 마치면 알림을 받을 화면으로 돌아와 다시 연결해 주세요.</p>
    <button type="button" onClick={()=>dialog.current.close()}>닫기</button>
  </dialog>;
}

function showPermissionError(error, dialog, setMessage) {
  if (window.Notification?.permission === 'denied') {
    setMessage('이 사이트의 알림이 차단되어 있습니다.');
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  } else setMessage(error.message);
}

async function connectDevice(uid, publicKey, askPermission) {
  const subscription = await subscribe(publicKey, askPermission);
  if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
  return alertSettings({action:'connect', uid, subscription});
}

export function AccountWaitNotifications({uid, settingsPage}) {
  const [config,setConfig] = useState(null);
  const [message,setMessage] = useState('');
  const [connected,setConnected] = useState(false);
  const [busy,setBusy] = useState(false);
  const permissionHelp = useRef(null);
  const enabled = config?.settings.enabled ?? true;
  const publicKey = config?.publicKey;
  const {ios,standalone} = detectInstallEnvironment();
  const supported = 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
  const canConnect = config && enabled && supported && (!ios || standalone);

  useEffect(() => {
    let current = true;
    alertSettings({action:'read'}).then(result => { if (current) setConfig(result); })
      .catch(() => { if (current) setMessage('알림 설정을 불러오지 못했습니다. 새로고침해 주세요.'); });
    return () => { current = false; };
  }, [uid]);

  useEffect(() => {
    let current = true;
    if (enabled && supported && Notification.permission === 'granted' && publicKey) {
      connectDevice(uid, publicKey, false).then(result => {
        if (current) setConnected(result.connected);
      }).catch(() => { if (current) setMessage('이 기기의 알림 연결을 다시 시도해 주세요.'); });
    }
    return () => { current = false; };
  }, [uid, enabled, publicKey, supported]);

  async function toggle() {
    setBusy(true); setMessage('');
    try {
      const result = await alertSettings({action:'save', enabled:!enabled, extra:config.settings.extra || []});
      setConfig({...config,settings:result.settings});
      setConnected(false);
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  async function allow() {
    if (busy) return;
    setBusy(true); setMessage('');
    try { setConnected((await connectDevice(uid, publicKey, true)).connected); }
    catch (error) { setConnected(false); showPermissionError(error, permissionHelp, setMessage); }
    finally { setBusy(false); }
  }
  if (!settingsPage && !enabled) return null;
  if (!config && !message) return null;
  return <section className="panel" aria-label="예약 대기 알림">
    <h2>예약 대기 알림</h2>
    {settingsPage && config && <label className="switch-row">전체 푸시 알림
      <input type="checkbox" checked={enabled} onChange={toggle} disabled={busy}/></label>}
    {config && enabled && (ios && !standalone ? <p>아이폰·아이패드는 홈 화면에 추가한 아이콘으로 열어 주세요. <a href={base+'download.html'}>설치 안내</a></p>
      : !supported ? <p>이 브라우저에서는 푸시 알림을 지원하지 않습니다.</p>
      : <p>{connected && Notification.permission === 'granted' ? '이 기기에서는 사이트를 닫아도 대기 알림을 받을 수 있습니다.' : '이 기기에서 알림을 켜면 사이트를 닫아도 내 차례가 다가올 때 알려 드립니다.'}</p>)}
    <div className="wait-alert-actions">
      {canConnect && <button type="button" disabled={busy} onClick={allow}>{connected && Notification.permission === 'granted' ? '알림 연결 확인' : '이 기기에서 알림 받기'}</button>}
      {!settingsPage && <a className="secondary" href={base+'settings.html'}><Settings size={18} aria-hidden="true"/>알림 설정</a>}
      {(settingsPage || !canConnect) && <button type="button" className="secondary" onClick={()=>permissionHelp.current?.showModal()}>브라우저별 알림 안내</button>}
    </div>
    {message && <p role="status">{message}</p>}
    <PermissionHelp dialog={permissionHelp}/>
  </section>;
}

export function WaitAlerts({boothId, config, onSave}) {
  const {settings,publicKey}=config;
  const override=settings.booths?.[boothId];
  const enabled=override?.enabled ?? settings.enabled ?? true;
  const extra=override?.extra ?? settings.extra ?? [];
  const [number,setNumber]=useState('');
  const permissionHelp = useRef(null);
  const [busy,setBusy]=useState(false), [message,setMessage]=useState('');
  async function save(nextEnabled,nextExtra,inherit=false) {
    if (busy) return;
    setBusy(true);setMessage('');
    try {
      const subscription=nextEnabled && !inherit ? await subscribe(publicKey) : null;
      const result=await alertSettings({action:'save',boothId,enabled:nextEnabled,extra:nextExtra,inherit,subscription});
      onSave(result.settings);setNumber('');
    } catch(error) {if (nextEnabled && !inherit) showPermissionError(error, permissionHelp, setMessage); else setMessage(error.message);}
    finally {setBusy(false);}
  }
  function add() {
    const n=Number(number);
    if (!Number.isSafeInteger(n) || n<2) {setMessage('팀 수는 2 이상의 정수로 입력해 주세요.');return;}
    if (extra.includes(n)) {setMessage('이미 등록한 시점입니다.');return;}
    void save(enabled,[...extra,n]);
  }
  return <fieldset disabled={busy}><legend>{boothId==='council'?'학생회 대기 푸시 알림':boothId?'이 부스 알림':'전체 푸시 알림'}</legend>
    <button type="button" className={enabled?'secondary':''} aria-pressed={enabled}
      onClick={()=>save(!enabled,extra)}>{enabled?'알림 끄기':'알림 켜기'}</button>
    {enabled && (!boothId || !settings.enabled) && <button type="button" className="secondary" onClick={()=>save(true,extra)}>이 기기 알림 연결</button>}
    {boothId && override && <button type="button" className="secondary"
      onClick={()=>save(Boolean(settings.enabled),settings.extra || [],true)}>전체 설정 따르기</button>}
    <p>앞에 한 팀이 남았을 때와 내 차례가 되었을 때 기본 알림을 보냅니다.</p>
    {extra.map(n=><button type="button" className="secondary" key={n} aria-label={n+'팀 전 알림 삭제'}
      onClick={()=>save(enabled,extra.filter(value=>value!==n))}>{n}팀 전 ×</button>)}
    <label>앞에 몇 팀이 남았을 때 추가 알림을 받을까요?<input type="number" min="2" step="1" value={number}
      onChange={e=>setNumber(e.target.value)}/></label>
    <button type="button" className="secondary" onClick={add}>시점 추가</button>
    {message && <p role="status">{message}</p>}
    <PermissionHelp dialog={permissionHelp}/>
  </fieldset>;
}

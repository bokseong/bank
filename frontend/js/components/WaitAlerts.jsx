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
    web: '복성페이 탭에서 알림을 켤 수 있습니다. 차단했다면 더보기(⋮) → 사이트 제어 → 권한 → 알림에서 ‘허용’을 선택하세요.',
    shots: [
      {src: 'images/alert-help/chrome-menu.webp', width: 640, height: 832, caption: '① 오른쪽 위 더보기(⋮)를 누르고 ‘사이트 제어’를 고르세요.'},
      {src: 'images/alert-help/chrome-permissions.webp', width: 640, height: 390, caption: '② ‘권한’을 눌러 알림을 ‘허용’으로 바꾸세요.'},
    ],
    pwa: 'Chrome 메뉴에서 복성페이를 설치한 뒤 홈 화면 아이콘으로 여세요. 차단했다면 같은 주소를 Chrome에서 열어 사이트 권한을 확인하세요. 휴대폰의 앱 알림 설정에서도 복성페이 또는 Chrome의 알림을 켜 주세요.',
  },
  {
    id: 'ios', title: 'iPhone·iPad · Safari 또는 Chrome',
    web: 'iOS·iPadOS 16.4 이상에서 복성페이를 열고 공유 → 홈 화면에 추가를 누르세요. ‘웹 앱으로 열기’가 보이면 켜 주세요. 대기 알림은 홈 화면 아이콘으로 열어야 받을 수 있습니다.',
    pwa: '홈 화면의 복성페이 아이콘으로 열고 알림을 허용하세요. 이미 차단했다면 기기 설정 → 알림에서 홈 화면에 추가한 앱 이름을 선택하고 ‘알림 허용’을 켜 주세요.',
  },
];

function PermissionHelp({dialog}) {
  const { ios, android } = typeof window === 'undefined' ? {} : detectInstallEnvironment();
  const currentGuide = ios ? 'ios' : android ? 'chrome' : null;
  return <dialog ref={dialog} aria-label="Chrome·Safari 알림 안내">
    <h3>Chrome·Safari 알림 안내</h3>
    {notificationGuides.map(({id, title, web, pwa, shots = []}) => <details key={id} open={id === currentGuide}>
      <summary>{title}</summary>
      <p><strong>웹으로 열었을 때</strong><br/>{web}</p>
      {shots.map(shot => <figure key={shot.src} className="wa-guide-shot">
        <img src={base + shot.src} width={shot.width} height={shot.height} alt="" loading="lazy"/>
        <figcaption>{shot.caption}</figcaption>
      </figure>)}
      <p><strong>홈 화면 앱(PWA)으로 열었을 때</strong><br/>{pwa}</p>
    </details>)}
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

// 켜기·끄기 스위치. 누르는 영역은 44px 이상이고, 화면 읽기에는 스위치로 읽힌다.
function Switch({on, label, disabled, onChange}) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
    className="plain wa-switch" onClick={onChange}><span aria-hidden="true"/></button>;
}

function boothNote(booth) {
  if (booth.status === 'held') return '보류 중';
  const now = booth.status === 'ready' ? '준비 완료' : booth.ahead === 0 ? '곧 차례' : Number.isInteger(booth.ahead) ? `앞에 ${booth.ahead}팀` : '';
  const when = booth.batchSize > 1 ? `${booth.batchSize}팀·1팀 남으면 알림` : '1팀 남으면 알림';
  return [now, when].filter(Boolean).join(' · ');
}

// 차례 알림 설정(시안 C). 알림 시점은 고르지 않는다: 부스가 정한 팀 수, 1팀 전, 내 차례에 온다.
// - 맨 위 스위치 하나가 '이 휴대폰 연결'과 '알림 켜기'를 함께 한다.
// - booths가 있으면(내 대기 현황) 기다리는 부스마다 켜고 끌 수 있다.
export function WaitAlertPanel({uid, config, onSave, booths = null}) {
  const {settings, publicKey} = config;
  const enabled = settings.enabled ?? true;
  const permissionHelp = useRef(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [permission, setPermission] = useState(() => (typeof Notification === 'undefined' ? 'default' : Notification.permission));
  const {ios, standalone} = typeof window === 'undefined' ? {} : detectInstallEnvironment();
  const supported = typeof window !== 'undefined' && 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
  const needsHomeScreen = ios && !standalone;
  const [connected, setConnected] = useState(null);
  const permitted = enabled && supported && !needsHomeScreen && permission === 'granted';
  const checking = Boolean(permitted && uid && publicKey && connected === null);
  const on = permitted && connected === true;

  useEffect(() => {
    const resume = () => {
      if (document.hidden || busy) return;
      setPermission(window.Notification?.permission || 'default');
      setConnected(null);
      setMessage('');
    };
    document.addEventListener('visibilitychange',resume);
    return () => document.removeEventListener('visibilitychange',resume);
  }, [busy]);

  useEffect(() => {
    if (!checking || busy) return;
    let current = true;
    connectDevice(uid, publicKey, false).then(result => {
      if (current) setConnected(result.connected === true);
    }).catch(() => { if (current) setConnected(false); });
    return () => { current = false; };
  }, [checking, uid, publicKey, busy]);

  async function run(work) {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
      const result = await work();
      if (auth.currentUser?.uid === uid) onSave(result.settings);
    }
    catch (error) { showPermissionError(error, permissionHelp, setMessage); }
    finally {
      setBusy(false);
      if (typeof Notification !== 'undefined') setPermission(Notification.permission);
    }
  }
  const disableAll = () => run(async () => {
    const result = await alertSettings({action:'save', uid, enabled:false, extra:[]});
    setConnected(false);
    return result;
  });
  const toggleAll = () => on ? disableAll() : run(async () => {
    const subscription = await subscribe(publicKey, true);
    if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
    const result = await alertSettings({action:'save', uid, enabled:true, extra:[], subscription});
    setConnected(true);
    return result;
  });
  const toggleBooth = (boothId, boothOn) => run(() => alertSettings(boothOn
    ? {action:'save', uid, boothId, enabled:false, extra:[]}
    : {action:'save', uid, boothId, enabled:true, extra:[], inherit:true}));

  const status = needsHomeScreen ? '홈 화면에 추가한 앱에서 켤 수 있어요'
    : !supported ? '이 브라우저는 알림을 지원하지 않아요'
    : checking ? '이 기기의 알림 연결을 확인하고 있어요'
    : on ? '이 휴대폰 · 켜짐'
    : permitted ? '연결을 확인하지 못했어요. 다시 켜 주세요.'
    : permission === 'denied' ? '이 휴대폰에서 알림이 차단돼 있어요'
    : enabled && permission !== 'granted' ? '이 휴대폰에서 아직 허용하지 않았어요' : '꺼짐';
  return <div className="wa">
    <div className="wa-group">
      <div className="wa-row">
        <span><b>차례 알림 받기</b><small>{status}</small></span>
        <Switch on={on} label="차례 알림 받기" disabled={busy || checking || needsHomeScreen || !supported} onChange={toggleAll}/>
      </div>
    </div>
    {needsHomeScreen
      ? <p className="wa-note"><strong>아이폰·아이패드 알림 안내</strong> · 홈 화면에 추가한 아이콘으로 열어야 알림이 와요. <a href={base + 'download.html'}>홈 화면에 추가하는 방법</a></p>
      : <p className="wa-note">켜면 이 휴대폰에서 알림 허용을 물어봐요. 부스가 정한 때와 내 차례, 자동 충전 입금 기한이 끝날 때 알려 드려요.</p>}

    {enabled && !on && !checking && <button type="button" className="plain wa-help" disabled={busy} onClick={disableAll}>모든 기기에서 차례 알림 끄기</button>}

    {on && booths && booths.length > 0 && <>
      <h3 className="wa-label">기다리는 부스</h3>
      <div className="wa-group">
        {booths.map(booth => {
          const boothOn = settings.booths?.[booth.boothId]?.enabled ?? enabled;
          return <div className="wa-row" key={booth.boothId}>
            <span><b>{booth.name}</b><small>{boothNote(booth)}</small></span>
            <Switch on={boothOn} label={`${booth.name} 알림`} disabled={busy} onChange={() => toggleBooth(booth.boothId, boothOn)}/>
          </div>;
        })}
      </div>
    </>}
    {on && !booths && <p className="wa-note">부스마다 끄려면 <a href={base + 'reservations.html'}>내 대기 현황</a>에서 바꿀 수 있어요.</p>}

    {message && <p className="wa-note wa-note--error" role="status">{message}</p>}
    <button type="button" className="plain wa-help" aria-haspopup="dialog" onClick={() => permissionHelp.current?.showModal()}>알림이 안 오나요?</button>
    <PermissionHelp dialog={permissionHelp}/>
  </div>;
}

export function AccountWaitNotifications({uid, settingsPage}) {
  const [config,setConfig] = useState(null);
  const [message,setMessage] = useState('');
  const [connected,setConnected] = useState(null);
  const [busy,setBusy] = useState(false);
  const permissionHelp = useRef(null);
  const enabled = config?.settings.enabled ?? true;
  const publicKey = config?.publicKey;
  const {ios,standalone} = detectInstallEnvironment();
  const supported = 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
  const canConnect = config && enabled && supported && (!ios || standalone);
  const canAutoConnect = Boolean(canConnect && publicKey && Notification.permission === 'granted');

  useEffect(() => {
    let current = true;
    alertSettings({action:'read'}).then(result => { if (current) setConfig(result); })
      .catch(() => { if (current) setMessage('알림 설정을 불러오지 못했습니다. 새로고침해 주세요.'); });
    return () => { current = false; };
  }, [uid]);

  useEffect(() => {
    let current = true;
    if (!settingsPage && canAutoConnect && connected === null) {
      connectDevice(uid, publicKey, false).then(result => {
        if (current) setConnected(result.connected === true);
      }).catch(() => {
        if (current) {
          setConnected(false);
          setMessage('이 기기의 알림 연결을 다시 시도해 주세요.');
        }
      });
    }
    return () => { current = false; };
  }, [uid, canAutoConnect, connected, publicKey, settingsPage]);

  // 설정 페이지는 내 대기 현황과 같은 스위치 화면을 쓴다.
  if (settingsPage) return <section className="panel" aria-label="차례 알림">
    <h2>차례 알림</h2>
    {config ? <WaitAlertPanel uid={uid} config={config} onSave={settings => setConfig(prev => ({...prev, settings}))}/> : message && <p role="status">{message}</p>}
  </section>;

  async function allow() {
    if (busy) return;
    setBusy(true); setMessage('');
    try { setConnected((await connectDevice(uid, publicKey, true)).connected); }
    catch (error) { setConnected(false); showPermissionError(error, permissionHelp, setMessage); }
    finally { setBusy(false); }
  }
  // 홈에서는 기기 연결 확인 중이거나 확인을 마쳤으면 설정 카드를 생략한다.
  if (!enabled || (canAutoConnect && connected !== false)) return null;
  if (!config && !message) return null;
  return <section className="panel" aria-label="차례 알림">
    <h2>차례 알림</h2>
    {config && (ios && !standalone ? <p>아이폰·아이패드는 홈 화면에 추가한 아이콘으로 열어 주세요. <a href={base+'download.html'}>설치 안내</a></p>
      : !supported ? <p>이 브라우저에서는 푸시 알림을 지원하지 않습니다.</p>
      : <p>이 휴대폰에서 알림을 켜면 사이트를 닫아도 내 차례와 자동 충전 입금 기한 만료를 알려 드려요.</p>)}
    <div className="wait-alert-actions">
      {canConnect && <button type="button" disabled={busy} onClick={allow}>이 휴대폰에서 알림 받기</button>}
      <a className="secondary" href={base+'settings.html'}><Settings size={18} aria-hidden="true"/>알림 설정</a>
    </div>
    {message && <p role="status">{message}</p>}
    <PermissionHelp dialog={permissionHelp}/>
  </section>;
}

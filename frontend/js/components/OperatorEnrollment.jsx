import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { sendEmailVerification, signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { operatorAction } from '../app/operatorAuth';

function errorText(error) {
  if (error?.code === 'functions/permission-denied' || error?.code === 'functions/invalid-argument' ||
      error?.code === 'functions/resource-exhausted' || error?.code === 'functions/failed-precondition')
    return error.message;
  return '인증을 마치지 못했습니다. 다시 로그인하거나 운영 본부에 문의하세요.';
}

export function OperatorEnrollment({user,onComplete,setup=false}) {
  const [state,setState] = useState(null);
  const [secret,setSecret] = useState('');
  const [code,setCode] = useState('');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  useEffect(()=>{
    let active = true;
    operatorAction('status',{setup}).then(result=>{
      if (!active || auth.currentUser !== user) return;
      if (result.required) setState(result);
      else onComplete(result.version);
    }).catch(error=>{if (active) setMessage(errorText(error));});
    return ()=>{active=false;};
  },[user,setup]);

  async function run(action) {
    if (busy || auth.currentUser !== user) return;
    setBusy(true); setMessage('');
    try { await action(); }
    catch (error) {
      setCode('');
      if (error.code === 'functions/failed-precondition') setSecret('');
      setMessage(errorText(error));
    } finally { setBusy(false); }
  }
  async function verify() {
    if (!/^[0-9]{6}$/.test(code)) return;
    const result = await operatorAction('verify',{code});
    setSecret(''); setCode('');
    if (result.verified && auth.currentUser === user) onComplete(result.version);
  }
  const uri = secret && 'otpauth://totp/'+encodeURIComponent('복성페이:'+user.email)+
    '?issuer='+encodeURIComponent('복성페이')+'&secret='+secret+'&algorithm=SHA1&digits=6&period=30';
  return <section className="auth-card">
    <h2>운영 계정 추가 인증</h2>
    <p>{user.email}</p>
    {!state ? (!message && <p>인증 상태를 확인하고 있습니다…</p>) : state.verifyEmail ? <>
      <p>처음 한 번 이메일 주소를 확인합니다. 메일의 링크를 연 뒤 이 화면으로 돌아오세요.</p>
      <button disabled={busy} onClick={()=>run(async()=>{
        await sendEmailVerification(user);
        setMessage('인증 메일을 보냈습니다. 스팸함도 확인하세요.');
      })}>인증 메일 보내기</button>
      <button disabled={busy} className="secondary" onClick={()=>run(async()=>{
        await user.reload();
        if (!user.emailVerified) return setMessage('아직 이메일이 확인되지 않았습니다.');
        await user.getIdToken(true);
        const next=await operatorAction('status',{setup});
        if (!next.required) onComplete(next.version);
        else setState(next);
      })}>이메일 확인 완료</button>
    </> : !state.registered && !secret ? <>
      <p>Google Authenticator 등 인증 앱을 준비하세요. 등록한 뒤에는 로그인할 때마다 앱의 6자리 코드만 입력하면 됩니다.</p>
      <button disabled={busy} onClick={()=>run(async()=>{
        const result=await operatorAction('begin');
        setSecret(result.secret);
      })}>인증 앱 등록 시작</button>
    </> : <form onSubmit={e=>{e.preventDefault();run(verify);}}>
      {secret && <>
        <p>5분 안에 인증 앱으로 QR을 스캔하거나 설정 키를 입력하세요. QR과 키를 공유하지 마세요.</p>
        <QRCodeSVG value={uri} size={184} marginSize={4} />
        <details><summary>설정 키 보기</summary><code style={{overflowWrap:'anywhere'}}>{secret}</code></details>
      </>}
      <label>인증 앱의 6자리 코드
        <input autoComplete="one-time-code" inputMode="numeric" required pattern="[0-9]{6}" maxLength={6}
          value={code} onChange={e=>setCode(e.target.value)} />
      </label>
      <button disabled={busy}>{secret?'등록하고 인증하기':'인증하기'}</button>
    </form>}
    {message && <p role="alert">{message}</p>}
    <button className="secondary" disabled={busy} onClick={()=>run(()=>signOut(auth))}>로그아웃</button>
  </section>;
}

export function OperatorPolicy({policy}) {
  const [setup,setSetup] = useState(false);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const enabled=policy?.enabled === true;
  async function change(next,version) {
    setBusy(true);
    try { await operatorAction('policy',{enabled:next,version}); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); setSetup(false); }
  }
  function start() {
    setError('');
    if (!window.confirm(enabled ? '모든 관리자와 입금 확인 담당자의 추가 인증 의무를 해제할까요?' :
      '본인 인증이 완료되면 모든 관리자와 입금 확인 담당자에게 추가 인증이 적용됩니다. 진행할까요?')) return;
    if (enabled) change(false,policy.version);
    else setSetup(true);
  }
  return <section className="panel">
    <h2>운영 계정 추가 인증</h2>
    <p>현재 <strong>{enabled?'필수':'꺼짐'}</strong> · 1~3급 관리자와 입금 확인 담당자에게만 적용됩니다.</p>
    <p>최초 이메일 확인 후 로그인마다 인증 앱의 6자리 코드를 사용합니다. 문자는 발송하지 않습니다. 켜면 다른 운영 기기도 추가 인증이 필요합니다.</p>
    {setup && !enabled ? <>
      <OperatorEnrollment user={auth.currentUser} setup onComplete={version=>change(true,version)} />
      <button type="button" className="secondary" disabled={busy} onClick={()=>setSetup(false)}>취소</button>
    </> : <button type="button" disabled={busy} onClick={start}>{enabled?'필수 인증 끄기':'본인 확인 후 필수 인증 켜기'}</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

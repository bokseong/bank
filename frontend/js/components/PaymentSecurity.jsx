import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { friendlyError } from '../domain';
import { authorize, paymentAction, registerKey } from '../app/accountSecurity';

const methods={none:'추가 인증 없이 결제',pin:'결제 PIN',otp:'결제용 인증 앱 OTP',passkey:'패스키'};

export function PaymentCode({method,code,onCode,label=''}) {
  if (!['pin','otp'].includes(method)) return null;
  return <label>{label}{methods[method]} 6자리
    <input type={method==='pin'?'password':'text'} inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
      autoComplete={method==='pin'?'off':'one-time-code'} required value={code}
      onChange={e=>onCode(e.target.value.replace(/[^0-9]/g,''))} />
  </label>;
}

export function PaymentSecurity({profile}) {
  const method=profile.paymentSecurity?.method || 'none';
  const [next,setNext]=useState(method), [busy,setBusy]=useState(false), [msg,setMsg]=useState('');
  const [code,setCode]=useState(''), [newCode,setNewCode]=useState(''), [repeat,setRepeat]=useState('');
  const [secret,setSecret]=useState('');
  const locked=!!profile.passkeyLockedAt, registered=!!profile.passkeyId && !locked;
  const uri='otpauth://totp/'+encodeURIComponent('복성페이 결제:'+auth.currentUser?.email)+
    '?issuer='+encodeURIComponent('복성페이 결제')+'&secret='+secret+'&digits=6&period=30';
  function clear() {setNewCode('');setRepeat('');setCode('');setSecret('');}
  async function run(action) {
    if (busy) return;
    setBusy(true);setMsg('');
    try { await action(); }
    catch (error) {setMsg(friendlyError(error));setCode('');setNewCode('');setRepeat('');}
    finally {setBusy(false);}
  }
  async function key() {
    if (registered) {
      if (!window.confirm('복성페이에서 패스키를 해제할까요? 기기에 저장된 키는 기기 설정에서 삭제할 수 있습니다.')) return;
      await paymentAction('removeKey');
      if ((await auth.currentUser.getIdTokenResult()).claims.passkeyLogin) await signOut(auth);
      setMsg('패스키를 해제했습니다.');
    } else {
      await registerKey();
      setMsg('패스키를 등록했습니다. 다음 로그인부터 사용할 수 있습니다.');
    }
  }
  async function save() {
    if (next==='pin' && newCode!==repeat) throw new Error('새 PIN이 일치하지 않습니다.');
    const grant=await authorize(method,'change',0,code);
    await paymentAction('savePayment',{...grant,method:next,newCode});
    clear();setMsg('결제 보안 설정을 저장했습니다.');
  }
  const change=method!==next || next==='pin';
  return <>
    <section className="password-reset-section">
      <h3>패스키 로그인</h3>
      <p>{locked?'유출된 비밀번호가 확인되어 패스키가 차단됐습니다. 비밀번호를 변경한 뒤 다시 로그인하여 패스키를 새로 등록하세요.':
        registered?'등록한 패스키로 기기 잠금을 해제해 로그인할 수 있습니다.':
        '가입 완료 후 기존 계정으로 다시 로그인하고, 10분 안에 개인 기기에서 등록하세요.'}</p>
      {registered && method==='passkey' && <p>해제하려면 먼저 결제 인증 방식을 변경하세요.</p>}
      <button className="secondary" type="button" disabled={busy || (registered && method==='passkey')}
        onClick={()=>run(key)}>{locked?'패스키 재등록':registered?'패스키 해제':'패스키 등록'}</button>
    </section>
    <section className="password-reset-section">
      <h3>결제 보안</h3>
      <p>현재 설정은 {methods[method]}입니다. 현장 QR과 예약 결제에 적용됩니다.</p>
      <form onSubmit={e=>{e.preventDefault();run(save);}}>
        <label>결제할 때 사용할 인증
          <select value={next} disabled={busy} onChange={e=>{clear();setNext(e.target.value);setMsg('');}}>
            {Object.entries(methods).map(([value,label])=><option key={value} value={value}
              disabled={value==='passkey'&&!registered}>{label}</option>)}
          </select>
        </label>
        {next==='pin' && <>
          <PaymentCode method="pin" label="새 " code={newCode} onCode={setNewCode} />
          <label>새 PIN 확인<input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="off" required
            value={repeat} onChange={e=>setRepeat(e.target.value.replace(/[^0-9]/g,''))} /></label>
        </>}
        {next==='otp' && change && <>
          <p>로그인용 OTP와 별도로 등록합니다. 설정 키를 다른 사람과 공유하지 마세요.</p>
          <button type="button" className="secondary" disabled={busy}
            onClick={()=>run(async()=>setSecret((await paymentAction('beginPaymentOtp')).secret))}>
            {secret?'새 등록 키 발급':'결제용 OTP 등록 시작'}
          </button>
          {secret && <>
            <p>5분 안에 인증 앱으로 QR을 스캔하거나 시간 기반 키를 입력하세요.</p>
            <QRCodeSVG value={uri} size={180} marginSize={4} />
            <details><summary>설정 키 보기</summary><code style={{overflowWrap:'anywhere'}}>{secret}</code></details>
            <PaymentCode method="otp" label="새 " code={newCode} onCode={setNewCode} />
          </>}
        </>}
        {change && <>
          <PaymentCode method={method} label="현재 " code={code} onCode={setCode} />
          {method==='passkey' && <p>변경하려면 기존 패스키 인증이 필요합니다.</p>}
          <button disabled={busy || (next==='otp'&&!secret)}>{busy?'인증 중…':'결제 보안 저장'}</button>
        </>}
      </form>
    </section>
    {msg && <p className="notice" role="status">{msg}</p>}
  </>;
}

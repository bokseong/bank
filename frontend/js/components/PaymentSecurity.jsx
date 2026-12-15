import { useState } from 'react';
import { signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { friendlyError } from '../domain';
import { authorize, paymentAction, registerKey } from '../app/accountSecurity';
import { PasskeyHelp } from './PasskeyHelp';

const methods={none:'추가 인증 없이 결제',pin:'결제 PIN',passkey:'패스키'};

export function PaymentCode({method,code,onCode,label=''}) {
  if (!Object.hasOwn(methods,method)) return <p role="alert">이전 결제 방식은 지원되지 않습니다. 설정에서 결제 보안 방식을 다시 선택하세요.</p>;
  if (method!=='pin') return null;
  return <label>{label}{methods[method]} 6자리
    <input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
      autoComplete="off" required value={code}
      onChange={e=>onCode(e.target.value.replace(/[^0-9]/g,''))} />
  </label>;
}

export function PaymentSecurity({profile}) {
  const method=profile.paymentSecurity?.method || 'none';
  const supported=Object.hasOwn(methods,method);
  const [next,setNext]=useState(supported ? method : ''), [busy,setBusy]=useState(false), [msg,setMsg]=useState('');
  const [code,setCode]=useState(''), [newCode,setNewCode]=useState(''), [repeat,setRepeat]=useState('');
  const locked=!!profile.passkeyLockedAt, registered=!!profile.passkeyId && !locked;
  const [keyFailed,setKeyFailed]=useState(false);
  function clear() {setNewCode('');setRepeat('');setCode('');}
  async function run(action) {
    if (busy) return;
    setBusy(true);setMsg('');setKeyFailed(false);
    try { await action(); }
    catch (error) {setKeyFailed(action===key || method==='passkey');setMsg(friendlyError(error));setCode('');setNewCode('');setRepeat('');}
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
    const grant=supported ? await authorize(method,'change',0,code) : {};
    await paymentAction('savePayment',{...grant,method:next,newCode});
    clear();setMsg('결제 보안 설정을 저장했습니다.');
  }
  const change=next && (method!==next || next==='pin');
  return <>
    <section className="password-reset-section">
      <h3>패스키 로그인</h3>
      <PasskeyHelp busy={busy} failed={keyFailed} />
      <p>{locked?'유출된 비밀번호가 확인되어 패스키가 차단됐습니다. 비밀번호를 변경한 뒤 다시 로그인하여 패스키를 새로 등록하세요.':
        registered?'등록한 패스키로 기기 잠금을 해제해 로그인할 수 있습니다.':
        '가입 완료 후 기존 계정으로 다시 로그인하고, 10분 안에 개인 기기에서 등록하세요.'}</p>
      {registered && method==='passkey' && <p>해제하려면 먼저 결제 인증 방식을 변경하세요.</p>}
      <button className="secondary" type="button" disabled={busy || (registered && method==='passkey')}
        onClick={()=>run(key)}>{locked?'패스키 재등록':registered?'패스키 해제':'패스키 등록'}</button>
    </section>
    <section className="password-reset-section">
      <h3>결제 보안</h3>
      {supported ? <p>현재 설정은 {methods[method]}입니다. 현장 QR과 예약 결제에 적용됩니다.</p>
        : <p role="alert">이전 결제 방식은 지원되지 않습니다. 다시 로그인한 뒤 10분 안에 새 방식을 선택하세요.</p>}
      <form onSubmit={e=>{e.preventDefault();run(save);}}>
        <label>결제할 때 사용할 인증
          <select value={next} disabled={busy} onChange={e=>{clear();setNext(e.target.value);setMsg('');}}>
            {!supported && <option value="" disabled>결제 인증 방식을 선택하세요</option>}
            {Object.entries(methods).map(([value,label])=><option key={value} value={value}
              disabled={value==='passkey'&&!registered}>{label}</option>)}
          </select>
        </label>
        {next==='pin' && <>
          <PaymentCode method="pin" label="새 " code={newCode} onCode={setNewCode} />
          <label>새 PIN 확인<input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="off" required
            value={repeat} onChange={e=>setRepeat(e.target.value.replace(/[^0-9]/g,''))} /></label>
        </>}
        {change && <>
          {supported && <PaymentCode method={method} label="현재 " code={code} onCode={setCode} />}
          {method==='passkey' && <p>변경하려면 기존 패스키 인증이 필요합니다.</p>}
          <button disabled={busy}>{busy?'인증 중…':'결제 보안 저장'}</button>
        </>}
      </form>
    </section>
    {msg && <p className="notice" role="status">{msg}</p>}
  </>;
}

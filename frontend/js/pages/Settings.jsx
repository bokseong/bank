import { EmailAuthProvider, deleteUser, reauthenticateWithCredential, reauthenticateWithPopup, sendPasswordResetEmail } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { checkPassword } from "../../public/password-defense.js";
import { useEffect, useState } from "react";
import { TEXT_SCALES, applyTextScale, displayRole, githubProvider, googleProvider, isRootAdmin, readTextScale, roles } from "../app/shared";
import { friendlyError, won } from "../domain";
import { auth, functions } from "../firebase";

import { PaymentSecurity } from '../components/PaymentSecurity';

export function ProfileChangeRequestForm({ profile }) {
  const [open, setOpen] = useState(false),
    [form, setForm] = useState({ name: profile.name || "", studentId: profile.studentId || "" }),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  useEffect(() => setForm({ name: profile.name || "", studentId: profile.studentId || "" }), [profile.name, profile.studentId]);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      await httpsCallable(functions, "requestProfileChange", { limitedUseAppCheckTokens: true })({
        name: form.name.trim(),
        studentId: form.studentId.replace(/\D/g, ""),
      });
      setOpen(false);
      setMsg("정보 수정 요청을 보냈습니다. 1급 관리자 승인 후 반영됩니다.");
    } catch (error) {
      setMsg(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return <section className="password-reset-section">
    <h3>{profile.isTeacher ? "이름 수정 요청" : "이름·학번 수정 요청"}</h3>
    <p>오타가 있으면 수정 요청을 제출하세요. 관리자가 승인하기 전에는 현재 정보가 유지됩니다.</p>
    {!open && <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(true)}>정보 수정 요청</button>}
    {open && <form onSubmit={submit} className="profile-change-form">
      <label>이름<input required maxLength="20" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      {!profile.isTeacher && <label>학번<input required inputMode="numeric" maxLength="10" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value.replace(/\D/g, "") })} /></label>}
      <button disabled={busy}>{busy ? "요청 전송 중…" : "관리자 승인 요청"}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { setOpen(false); setForm({ name: profile.name || "", studentId: profile.studentId || "" }); }}>취소</button>
    </form>}
    {msg && <p className="notice">{msg}</p>}
  </section>;
}

export function UserSettings({ profile }) {
  const [msg, setMsg] = useState(""),
    [withdrawOpen, setWithdrawOpen] = useState(false),
    [confirmedBalance,setConfirmedBalance] = useState(null),
    [forfeit,setForfeit] = useState(false),
    [password, setPassword] = useState(""),
    [textScale, setTextScale] = useState(readTextScale),
    [busy, setBusy] = useState(false);
  function changeTextScale(value) {
    setTextScale(applyTextScale(value));
    setMsg("글자 크기를 적용했습니다.");
  }
  async function requestPasswordReset() {
    const email = auth.currentUser?.email;
    if (!email) {
      setMsg("비밀번호 재설정 메일을 보낼 이메일 주소가 없습니다.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      await sendPasswordResetEmail(auth, email);
      setMsg(`${email} 주소로 비밀번호 재설정 메일을 보냈습니다. 받은편지함과 스팸함을 확인해 주세요.`);
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function withdraw(e) {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user) return;
    if (isRootAdmin(user)) {
      setMsg("절대 관리자 계정은 이 화면에서 탈퇴할 수 없습니다.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const providerId = user.providerData[0]?.providerId;
      if (providerId === "password") {
        if (!password) throw new Error("탈퇴하려면 비밀번호를 입력해 주세요.");
        setPassword("");
        await checkPassword(functions, httpsCallable, user.email, password);
        await reauthenticateWithCredential(
          user,
          EmailAuthProvider.credential(user.email, password),
        );
      } else if (providerId === "google.com") {
        await reauthenticateWithPopup(user, googleProvider);
      } else if (providerId === "github.com") {
        await reauthenticateWithPopup(user, githubProvider);
      } else {
        throw new Error("이 로그인 방식은 재인증을 지원하지 않습니다.");
      }
      await user.getIdToken(true);
      await httpsCallable(functions, "deleteOwnProfile", { limitedUseAppCheckTokens: true })({forfeitBalance:forfeit,confirmedBalance});
      await deleteUser(user);
      setWithdrawOpen(false);
      setPassword("");
      setMsg("회원 탈퇴가 완료되었습니다.");
    } catch (e) {
      if (Number.isSafeInteger(e.details?.balance)) {
        setConfirmedBalance(e.details.balance); setForfeit(false); return;
      }
      setMsg(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel settings-page">
      <h2>내 정보 및 설정</h2>
      <dl>
        <div>
          <dt>이름</dt>
          <dd>{profile.name}</dd>
        </div>
        <div>
          <dt>학번</dt>
          <dd>{profile.studentId || "-"}</dd>
        </div>
        <div>
          <dt>계정</dt>
          <dd>{auth.currentUser?.email}</dd>
        </div>
        <div>
          <dt>등급</dt>
          <dd>{roles[displayRole(profile)]}</dd>
        </div>
        <div>
          <dt>잔액</dt>
          <dd>{won(profile.balance)}</dd>
        </div>
      </dl>
      <section className="password-reset-section">
        <h3>글자 크기</h3>
        <p>이 기기에서 웹사이트와 설치형 웹 앱(PWA)의 글자 크기를 조절합니다.</p>
        <label>화면 글자 크기<select value={textScale} onChange={(e) => changeTextScale(e.target.value)}>{TEXT_SCALES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </section>
      <PaymentSecurity key={profile.id + (profile.paymentSecurity?.version || '')} profile={profile} />
      <ProfileChangeRequestForm profile={profile} />
      <section className="password-reset-section">
        <h3>비밀번호</h3>
        <p>현재 계정 이메일로 비밀번호 재설정 링크를 보냅니다.</p>
        <button type="button" className="secondary" disabled={busy} onClick={requestPasswordReset}>비밀번호 찾기 및 재설정</button>
      </section>
      {msg && <p className="notice">{msg}</p>}
      {!isRootAdmin(auth.currentUser) && (
        <section className="withdraw-section">
          <h3>회원 탈퇴</h3>
          <p>계정과 내 프로필이 삭제됩니다. 이미 처리된 거래 기록은 정산·감사 목적으로 보존됩니다.</p>
          <button className="danger" type="button" onClick={() => {setConfirmedBalance(null); setForfeit(false); setWithdrawOpen(true);}}>회원 탈퇴</button>
        </section>
      )}
      {withdrawOpen && (
        <div className="legal-backdrop" role="presentation" onClick={() => !busy && setWithdrawOpen(false)}>
          <form className="legal-modal withdraw-modal" onSubmit={withdraw} onClick={(e) => e.stopPropagation()}>
            <h2>회원 탈퇴</h2>
            <p>탈퇴를 진행하면 대기 중인 예약이 취소되고 결제한 포인트가 환불됩니다. 남은 포인트가 있으면 금액을 확인하고 포기에 동의해야 계정이 삭제됩니다.</p>
            {auth.currentUser?.providerData[0]?.providerId === "password" && (
              <label>비밀번호<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            )}
            {msg && <p role="status">{msg}</p>}
            {confirmedBalance !== null && <label><input type="checkbox" checked={forfeit} onChange={e=>setForfeit(e.target.checked)} />
              예약 취소·환불 후 잔액 {won(confirmedBalance)}을 포기하고 탈퇴하는 데 동의합니다.</label>}
            <button className="danger" disabled={busy || (confirmedBalance !== null && !forfeit)}>{busy ? "탈퇴 처리 중…" : "계정 삭제 및 탈퇴"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setWithdrawOpen(false)}>취소</button>
          </form>
        </div>
      )}
    </section>
  );
}

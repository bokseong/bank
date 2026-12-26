import { SignupNotices } from "../components/LegalModal";
import { StudentIdInput } from "../components/StudentIdInput";
import { signOut } from "firebase/auth";
import {httpsCallable} from '../app/deviceCall';
import { useState } from "react";
import { base } from "../app/shared";
import { friendlyError } from "../domain";
import { rememberRoute } from "../../public/profile-access.js";
import { auth, functions } from "../firebase";
import { db } from "../firestoreClient";

export function Signup({ uid }) {
  const [type, setType] = useState("");
  const [name, setName] = useState("");
  const [studentId, setStudentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isTeacher = type === "teacher";

  async function submit(event) {
    event.preventDefault();
    if (busy || auth.currentUser?.uid !== uid) return;
    if (!name.trim()) {
      setError("이름을 입력해 주세요.");
      return;
    }
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const {data} = await httpsCallable(functions, "provisionUserProfile")({
        name: name.trim(), isTeacher, ...(isTeacher ? {} : {studentId}),
        consentVersion: "2026-12-26", termsAccepted: form.has("terms"), privacyAccepted: form.has("privacy"),
      });
      if (auth.currentUser?.uid === uid) {
        if (data?.state === 'created') rememberRoute(db, uid, isTeacher ? 't-' + uid : data.studentId);
        window.location.replace(base);
      }
    } catch (e) {
      setError(e.code === "functions/already-exists" ? "이미 등록된 학번입니다. 학번을 확인해 주세요." : friendlyError(e));
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await signOut(auth);
      window.location.replace(base);
    } catch (e) {
      setError(friendlyError(e));
      setBusy(false);
    }
  }

  return <main className="first-signup auth-card">
    <h1>회원가입</h1>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <legend>학생이신가요?</legend>
        <label className="signup-option"><input type="radio" name="type" required checked={type === "student"} onChange={() => { setType("student"); setError(""); }} />네, 학생입니다</label>
        <label className="signup-option"><input type="radio" name="type" required checked={isTeacher} onChange={() => { setType("teacher"); setError(""); }} />아니요, 교사입니다</label>
      </fieldset>
      {type && <fieldset disabled={busy}>
        <legend>가입 정보</legend>
        <label>이름<input required autoComplete="name" maxLength={20} value={name} onChange={e => setName(e.target.value)} /></label>
        {!isTeacher && <label>학번<StudentIdInput required value={studentId} onChange={setStudentId} /></label>}
        <p><strong>행사 후 개인별 미사용 포인트, 학생회 부스 수입과 기부 부스에 모인 포인트는 전액 기부할 예정입니다.</strong> 정산은 12월 29일 오후 8시경으로 예정돼 있으며 기부처는 미정입니다. 정산된 잔액은 사용할 수 없고 현금으로 환급되지 않습니다. 기부 동의나 정산에 관한 문의는 행사 문의 채팅방에서 받습니다.</p>
        <SignupNotices />
        <label className="signup-option"><input required type="checkbox" name="terms" />이용약관에 동의합니다.</label>
        <label className="signup-option"><input required type="checkbox" name="privacy" />개인정보 수집·이용에 동의합니다.</label>
      </fieldset>}
      {error && <p role="alert" className="error">{error}</p>}
      <button type="submit" disabled={busy || !type}>가입 완료</button>
      <button type="button" className="secondary" disabled={busy} onClick={cancel}>가입 취소</button>
    </form>
  </main>;
}

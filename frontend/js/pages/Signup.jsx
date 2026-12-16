import { signOut } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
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
        termsAccepted: form.has("terms"), privacyAccepted: form.has("privacy"),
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
        {!isTeacher && <label>학번<input required inputMode="numeric" pattern="[0-9]{1,10}" maxLength={10} value={studentId} onChange={e => setStudentId(e.target.value)} /></label>}
        <p><a href={base + "about.html"} target="_blank" rel="noopener noreferrer">이용약관 및 개인정보 수집·이용 안내 보기 (새 탭)</a></p>
        <label className="signup-option"><input required type="checkbox" name="terms" />이용약관에 동의합니다.</label>
        <label className="signup-option"><input required type="checkbox" name="privacy" />개인정보 수집·이용에 동의합니다.</label>
      </fieldset>}
      {error && <p role="alert" className="error">{error}</p>}
      <button type="submit" disabled={busy || !type}>가입 완료</button>
      <button type="button" className="secondary" disabled={busy} onClick={cancel}>가입 취소</button>
    </form>
  </main>;
}

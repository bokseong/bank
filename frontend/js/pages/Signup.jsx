import { createUserWithEmailAndPassword, deleteUser, signInWithPopup, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useState } from "react";
import { base } from "../app/shared";
import { LegalModal } from "../components/LegalModal";
import { ProviderButtons } from "../components/ProviderButtons";
import { friendlyError } from "../domain";
import { auth, db, functions } from "../firebase";
import SchoolLogo from "../logo";

export function Signup() {
  const [form, setForm] = useState({
      name: "",
      isTeacher: false,
      studentId: "",
      email: "",
      password: "",
      confirm: "",
      termsAccepted: false,
      privacyAccepted: false,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [legal, setLegal] = useState(null);
  async function createProfile() {
    await httpsCallable(functions, "provisionUserProfile")({
      name: form.name.trim(),
      isTeacher: form.isTeacher,
      ...(form.isTeacher ? {} : {studentId: form.studentId.trim()}),
      termsAccepted: form.termsAccepted,
      privacyAccepted: form.privacyAccepted,
    });
  }
  function validIdentity() {
    if (!form.name.trim() || (!form.isTeacher && !form.studentId.trim())) {
      setError(form.isTeacher ? "이름을 입력해 주세요." : "이름과 학번을 입력해 주세요.");
      return false;
    }
    if (!form.termsAccepted || !form.privacyAccepted) {
      setError("이용약관과 개인정보 수집·이용에 모두 동의해 주세요.");
      return false;
    }
    return true;
  }
  async function submit(e) {
    e.preventDefault();
    if (!validIdentity()) return;
    if (form.password !== form.confirm)
      return setError("비밀번호가 일치하지 않습니다.");
    setBusy(true);
    setError("");
    try {
      const c = await createUserWithEmailAndPassword(
        auth,
        form.email,
        form.password,
      );
      try {
        await createProfile();
      } catch (e) {
        await deleteUser(c.user);
        throw e;
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function oauth(provider) {
    if (!validIdentity()) return;
    setBusy(true);
    setError("");
    try {
      const result = await signInWithPopup(auth, provider);
      const existing = await getDoc(doc(db, "users", result.user.uid));
      if (existing.exists()) {
        await signOut(auth);
        throw new Error(
          "이미 가입된 계정입니다. 로그인 페이지를 이용해 주세요.",
        );
      }
      await createProfile();
    } catch (e) {
      await signOut(auth).catch(() => {});
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <section className="hero">
        <div className="mark">
          <SchoolLogo />
          복성고 축제은행
        </div>
        <h1>
          축제은행 계정
          <br />
          회원가입
        </h1>
        <p>
          가입을 완료하면 바로 축제은행 기능을 이용할 수 있습니다.
        </p>
      </section>
      <section className="auth-card signup-card">
        <h2>회원가입</h2>
        <p>본인의 정확한 정보를 입력하세요.</p>
        <label>
          가입 유형
          <select value={form.isTeacher ? "teacher" : "student"} onChange={e => setForm({...form, isTeacher:e.target.value === "teacher"})}>
            <option value="student">학생</option>
            <option value="teacher">교사</option>
          </select>
        </label>
        <label>
          이름
          <input
            required
            maxLength="20"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        {!form.isTeacher && <label>
          학번
          <input
            required
            maxLength="10"
            placeholder="예: 2901"
            value={form.studentId}
            onChange={(e) =>
              setForm({ ...form, studentId: e.target.value.replace(/\D/g, "") })
            }
          />
        </label>}
        <div className="legal-consent">
          <label className="consent-row">
            <input
              type="checkbox"
              checked={form.termsAccepted}
              onChange={(e) =>
                setForm({ ...form, termsAccepted: e.target.checked })
              }
            />
            <span>
              <b>[필수]</b> 이용약관에 동의합니다.
              <button type="button" onClick={() => setLegal("terms")}>
                내용 보기
              </button>
            </span>
          </label>
          <label className="consent-row">
            <input
              type="checkbox"
              checked={form.privacyAccepted}
              onChange={(e) =>
                setForm({ ...form, privacyAccepted: e.target.checked })
              }
            />
            <span>
              <b>[필수]</b> 개인정보 수집·이용에 동의합니다.
              <button type="button" onClick={() => setLegal("privacy")}>
                내용 보기
              </button>
            </span>
          </label>
        </div>
        <form onSubmit={submit}>
          <label>
            이메일
            <input
              type="email"
              required
              autoComplete="username"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          <label>
            비밀번호
            <input
              type="password"
              required
              minLength="6"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <label>
            비밀번호 확인
            <input
              type="password"
              required
              minLength="6"
              autoComplete="new-password"
              value={form.confirm}
              onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            />
          </label>
          {error && <div className="error">{error}</div>}
          <button disabled={busy}>
            {busy ? "가입 처리 중…" : "이메일로 가입"}
          </button>
        </form>
        <ProviderButtons busy={busy} onProvider={oauth} mode="회원가입" />
        <a className="auth-link" href={base}>
          로그인으로 돌아가기
        </a>
        {legal && <LegalModal type={legal} onClose={() => setLegal(null)} />}
      </section>
    </main>
  );
}

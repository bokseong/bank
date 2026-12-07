import { signOut } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { ArrowLeft, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { base, defaultConfig, navigateBackWithAnimation } from "../app/shared";
import { QuickNav } from "../components/QuickNav";
import { auth, db } from "../firebase";
import SchoolLogo from "../logo";

export function About() {
  const [siteConfig, setSiteConfig] = useState(defaultConfig);
  useEffect(() => {
    const unsubscribe = onSnapshot(
      doc(db, "settings", "config"),
      (snapshot) => {
        if (snapshot.exists()) {
          setSiteConfig({ ...defaultConfig, ...snapshot.data() });
        }
      },
      (error) => console.warn("사이트 db에서 설정을 불러오지 못했습니다.", error),
    );
    return unsubscribe;
  }, []);
  const legal = {
    terms: document.getElementById("terms-content")?.innerHTML || "",
    privacy: document.getElementById("privacy-content")?.innerHTML || "",
  };
  const contacts = document.getElementById("site-contact-content")?.innerHTML || "";
  const goBack = () => navigateBackWithAnimation(base);
  return (
    <main className="about-page">
      <header className="about-header">
        <a className="brand" href={base}><SchoolLogo />{siteConfig.festivalName}</a>
        <button type="button" className="logout" onClick={async () => { await signOut(auth).catch(() => {}); window.location.assign(base); }}>
          <LogOut />
          로그아웃
        </button>
      </header>
      <div className="about-content">
        <section className="about-intro">
          <span>ABOUT THE SERVICE</span>
          <h1>사이트 정보</h1>
          <p>학교 축제에서 현금과 잔돈 사용을 줄이고, 교내 포인트로 충전·결제·정산을 관리하기 위한 서비스입니다.</p>
        </section>
        <section className="info-card">
          <h2>운영 담당 및 환전소</h2>
          <div dangerouslySetInnerHTML={{ __html: contacts }} />
        </section>
        <section className="legal-grid" aria-live="polite">
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.terms || "<p>이용약관을 불러오는 중입니다…</p>" }} />
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.privacy || "<p>개인정보 수집 안내를 불러오는 중입니다…</p>" }} />
        </section>
        <p className="sync-note"> </p>
      </div>
      <button type="button" className="floating-back" onClick={goBack} aria-label="이전 페이지로 이동" title="뒤로가기">
        <ArrowLeft />
      </button>
      <QuickNav />
    </main>
  );
}

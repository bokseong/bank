import { base } from "../app/shared";
import { TopBar } from "../components/TopBar";
import { QuickNav } from "../components/QuickNav";

export function About() {
  const legal = {
    terms: document.getElementById("terms-content")?.innerHTML || "",
    privacy: document.getElementById("privacy-content")?.innerHTML || "",
  };
  const contacts = document.getElementById("site-contact-content")?.innerHTML || "";
  return (
    <main className="about-page">
      <TopBar title="사이트 정보" fallback={base} />
      <div className="about-content">
        <section className="about-intro">
          <span>ABOUT THE SERVICE</span>
          <h1>사이트 정보</h1>
          <p>복성페이에서 포인트를 충전하고 결제할 수 있습니다. 부스 지도에서 체험할 곳을 찾고, 내 대기 현황에서 예약 순서를 확인하세요.</p>
        </section>
        <section className="info-card">
          <h2>운영 및 문의 창구</h2>
          <div dangerouslySetInnerHTML={{ __html: contacts }} />
        </section>
        <section className="legal-grid" aria-live="polite">
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.terms || "<p>이용약관을 불러오는 중입니다…</p>" }} />
          <article className="info-card legal-body" dangerouslySetInnerHTML={{ __html: legal.privacy || "<p>개인정보 수집 안내를 불러오는 중입니다…</p>" }} />
        </section>
        <p className="sync-note"> </p>
      </div>
      <QuickNav />
    </main>
  );
}

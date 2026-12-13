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
          <p>이 사이트는 복성고에서 자체적으로 제작한 콘텐츠입니다. 버그 또는 오류는 신속히  알려주시면 감사하겠습니다!<br/>해당 페이지에는 이용약관 및 개인정보 수집 항목이 명시되어 있으므로 이용적 최소 한 번 읽어보시는 것을 추천드립니다.</p>
        </section>
        <section className="info-card">
          <h2>운영 및 문의 창구</h2>
          <p>이 사이트 또는 문제 상황을 대비하기 위한 비상 연락처 목록입니다. 문의 사항은 가급적 기부 부스(운영본부)를 이용해 주시고, 부득이한 경우에만 연락 부탁드립니다.</p>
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

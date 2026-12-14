import { useEffect } from "react";
import { useSession } from "../app/useSession";
import { base } from "../app/shared";
import { TopBar } from "../components/TopBar";
import { QuickNav, accountShortcuts } from "../components/QuickNav";

export function About() {
  const {profile,config}=useSession({publicPage:true});
  useEffect(()=>{
    if(location.hash==="#contact") document.getElementById("contact")?.scrollIntoView();
  },[]);
  const legal = {
    terms: document.getElementById("terms-content")?.innerHTML || "",
    privacy: document.getElementById("privacy-content")?.innerHTML || "",
    laws: document.getElementById("laws-content")?.innerHTML || "",
  };
  const contacts = document.getElementById("site-contact-content")?.innerHTML || "";
  return (
    <main className="about-page">
      <TopBar title="사이트 정보" fallback={base} />
      <div className="about-content">
        <section className="about-intro">
          <span>ABOUT THE SERVICE</span>
          <h1>사이트 정보</h1>
          <p>복성페이는 순천복성고등학교 축제에서 부스를 찾고, 예약하고, 포인트로 결제하는 복성고에서 자체 제작한 서비스입니다. <br/>가입 전에는 개인정보 수집 항목을, 충전 전에는 환불과 잔액 처리 기준을 확인해 주세요.</p>
          <div className="contact-links" role="navigation" aria-label="안내 바로가기">
            <a href="#terms">이용약관</a>
            <a href="#refunds">환불·정산</a>
            <a href="#privacy">개인정보 수집·이용</a>
            <a href="#rights">열람·삭제 요청</a>
            <a href="#laws">관련 법령</a>
          </div>
        </section>
        <section className="info-card" id="contact" style={{scrollMarginTop:"6rem"}}>
          <h2>운영 및 문의 창구</h2>
          <p>충전·결제 오류와 개인정보 관련 요청은 학생회 기부 부스(운영본부)에서 접수합니다. 방문이 어려우면 아래 연락처로 문의해 주세요. 공개 채팅에는 학번, 계좌번호, 거래 화면을 올리지 마세요. 비밀번호나 인증번호는 운영자에게도 보내지 마세요.</p>
          <div dangerouslySetInnerHTML={{ __html: contacts }} />
        </section>
        <section className="legal-grid" aria-label="약관과 개인정보 안내">
          <article className="info-card legal-body" id="terms" dangerouslySetInnerHTML={{ __html: legal.terms || "<p>이용약관을 불러오는 중입니다…</p>" }} />
          <article className="info-card legal-body" id="privacy" dangerouslySetInnerHTML={{ __html: legal.privacy || "<p>개인정보 수집 안내를 불러오는 중입니다…</p>" }} />
          <article className="info-card legal-body" id="laws" dangerouslySetInnerHTML={{ __html: legal.laws }} />
        </section>
      </div>
      <QuickNav shortcuts={accountShortcuts(profile,config)} />
    </main>
  );
}

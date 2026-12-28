import { useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { base } from "../app/shared";
import { codeTopics } from "../app/contactRouting";
import { codes, label } from "../../../functions/bank/bs-codes";
import { TopBar } from "../components/TopBar";
import { QuickNav, accountShortcuts } from "../components/QuickNav";
import { ContactLinks } from "../components/ContactLinks";
import { topics } from "./contactTopics";
import "./Contact.css";

const normalize = text => text.toLowerCase().replace(/\s/g, "");

function Issue({ id, title, advice }) {
  return <details className="contact-issue" name="contact-issue">
    <summary><span>{title}</span><ChevronDown aria-hidden="true" /></summary>
    <div className="contact-advice">
      <strong>먼저 확인해 보세요</strong>
      <p>{advice}</p>
    </div>
    <ContactLinks issue={id} />
  </details>;
}

export function Contact({ profile, config }) {
  const [query, setQuery] = useState("");
  const term = normalize(query);
  const matches = term ? topics.flatMap(({ issues }) =>
    issues.filter(([id, text]) => normalize(text).includes(term) || id.includes(term))) : [];
  const errors = term ? Object.keys(codeTopics).filter(code => normalize(label(code)).includes(term)) : [];

  return <main className="about-page">
    <TopBar title="문의하기" fallback={base} />
    <div className="about-content contact-guide">
      <h2>어떤 도움이 필요하세요?</h2>
      <p>상황을 선택해 대처 방법을 먼저 확인하세요. 해결되지 않으면 아래 담당자에게 문의하세요.</p>
      <label className="contact-search">
        <Search aria-hidden="true" />
        <input type="search" aria-label="문의 상황 또는 오류 코드 검색" placeholder="예) 입금, 예약 취소, BS-PAY-41"
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <p className="contact-safety">오류 코드와 발생 시각을 준비해 주세요. 비밀번호, 인증 링크, 학번, 계좌번호와 거래 화면은 보내지 마세요.</p>
      {term ? <>
        <p role="status">{errors.length + matches.length
          ? `검색 결과 ${errors.length + matches.length}건`
          : "일치하는 항목이 없어요. 다른 키워드로 검색해 주세요."}</p>
        {errors.map(code => <Issue key={code} id={codeTopics[code]} advice={codes[code][2]} title={label(code) + " · " + codes[code][1]} />)}
        {matches.map(([id, title, advice]) => <Issue key={id} id={id} advice={advice} title={title} />)}
      </> : topics.map(({ title, issues }) =>
        <details key={title} name="contact-topic">
          <summary><span>{title}</span><ChevronDown aria-hidden="true" /></summary>
          {issues.map(([id, text, advice]) => <Issue key={id} id={id} advice={advice} title={text} />)}
        </details>)}
    </div>
    <QuickNav shortcuts={accountShortcuts(profile, config)} />
  </main>;
}

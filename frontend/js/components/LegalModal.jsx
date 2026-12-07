import { useEffect, useState } from "react";

export function LegalModal({ type, onClose }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    const template = document.getElementById(`${type}-content`);
    setHtml(template?.innerHTML || "<p>본문을 입력해 주세요.</p>");
  }, [type]);
  return (
    <div className="legal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="legal-modal"
        role="dialog"
        aria-modal="true"
        aria-label={type === "terms" ? "이용약관" : "개인정보 수집 안내"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="legal-body" dangerouslySetInnerHTML={{ __html: html }} />
        <button type="button" onClick={onClose}>
          확인
        </button>
      </section>
    </div>
  );
}

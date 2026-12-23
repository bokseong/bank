import { useRef } from "react";
import { template } from "../app/aboutTemplate";

const notices = ["terms", "privacy", "laws"].map(template).join("");
const contact = template("site-contact");

export function SignupNotices({ contactOnly = false }) {
  const dialog = useRef(null);
  const title = contactOnly ? "관리자(개발자)에게 문의하기" : "가입 전 이용약관 및 개인정보 수집·이용 안내";
  return <>
    <button type="button" className="auth-link" onClick={() => {
      dialog.current.showModal();
      dialog.current.scrollTop = 0;
    }}>{title}</button>
    <dialog ref={dialog} className="legal-modal" aria-label={title}
      onClick={event => {
        if (event.target.closest('a[href="#contact"]')) {
          event.preventDefault();
          dialog.current.querySelector(".signup-contact").scrollIntoView();
        }
      }}>
      <button type="button" onClick={() => dialog.current.close()}>닫기</button>
      {!contactOnly && <div className="legal-body" dangerouslySetInnerHTML={{ __html: notices }} />}
      <section className="signup-contact"><h2>문의하기</h2><div dangerouslySetInnerHTML={{ __html: contact }} /></section>
      <button type="button" onClick={() => dialog.current.close()}>확인</button>
    </dialog>
  </>;
}

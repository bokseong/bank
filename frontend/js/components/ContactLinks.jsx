import { contactsFor } from "../app/contactRouting";

export function ContactLinks({ issue }) {
  const contacts = contactsFor(issue);
  if (!contacts.length) return <p>담당자 미정</p>;
  return <div className="contact-assignees">
    {contacts.map(({ name, href }) => href
      ? <a className="auth-link" key={name} href={href} target="_blank" rel="noopener noreferrer"
          style={{ padding: "12px 0" }}>{name} 오픈채팅</a>
      : <p key={name}>{name === "각 부스 대표" ? "각 부스 대표에게 현장에서 문의해 주세요." : name}</p>)}
  </div>;
}

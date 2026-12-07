import { ShieldCheck } from "lucide-react";
import { base } from "../app/shared";

export function AccessDenied() {
  return <main className="pending"><ShieldCheck /><h1>접근 권한이 없습니다</h1><p>이 페이지는 현재 계정의 권한으로 이용할 수 없습니다.</p><a className="about-button" href={`${base}index.html`}>홈으로 돌아가기</a></main>;
}

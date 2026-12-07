import { Download } from "lucide-react";
import { base } from "../app/shared";
import { auth } from "../firebase";
import { detectInstallEnvironment } from "../install";

// 로그인 화면에서는 떠 있는 다운로드 버튼이 로그인 버튼을 가리므로, 카드 안에 글자 링크로 보여 준다.
export function InstallLink() {
  if (detectInstallEnvironment().hideDownloads) return null;
  return (
    <a className="auth-install" href={`${base}download.html`}>
      <Download /> 앱으로 설치하기
    </a>
  );
}

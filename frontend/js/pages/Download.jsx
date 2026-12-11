import { ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { base } from "../app/shared";
import { TopBar } from "../components/TopBar";
import { useSession } from "../app/useSession";
import { accountShortcuts, QuickNav } from "../components/QuickNav";
import { detectInstallEnvironment } from "../install";

export function DownloadPage() {
  const { profile, config } = useSession({ publicPage: true });
  const environment = detectInstallEnvironment();
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installMessage, setInstallMessage] = useState("");
  useEffect(() => {
    const capturePrompt = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    window.addEventListener("beforeinstallprompt", capturePrompt);
    return () => window.removeEventListener("beforeinstallprompt", capturePrompt);
  }, []);

  async function installPwa() {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallMessage(choice.outcome === "accepted" ? "설치 요청을 완료했습니다." : "설치를 취소했습니다.");
      setInstallPrompt(null);
      return;
    }
    setInstallMessage(
      environment.ios
        ? "Safari의 공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 선택해 주세요."
        : "Chrome 메뉴(⋮)에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 선택해 주세요.",
    );
  }

  return (
    <main className="download-page">
      <TopBar title="앱 다운로드" fallback={`${base}index.html`} />
      <div className="download-content">
        <section className="download-intro">
          <span>INSTALL THE APP</span>
          <h1>사용할 기기에 맞게 설치하세요</h1>
          <p>iPhone·iPad·Android 모두 웹 앱으로 안전하고 간편하게 사용할 수 있습니다.</p>
        </section>
        <section className="download-grid">
          <article className="download-card recommended">
            <span className="download-badge">iPhone · iPad · Android · Galaxy Tab 권장</span>
            <h2>웹 앱으로 설치</h2>
            <p>앱 스토어 없이 홈 화면에 설치되며, 사이트가 업데이트되면 최신 기능이 자동으로 적용됩니다.</p>
            <p>아래 다운로드 버튼을 통해 바로 설치 가능합니다.</p>
            <button type="button" onClick={installPwa}>웹 앱 설치</button>
            {installMessage && <p className="install-message" role="status">{installMessage}</p>}
            <p></p>
            <p><b>버튼으로 다운로드가 안될 시 해결 방법</b></p>
            <ol>
              <li>Android: Chrome 메뉴(⋮)에서 <b>앱 설치</b> 또는 <b>홈 화면에 추가</b></li>
              <li>iPhone·iPad: Safari 공유 메뉴에서 <b>홈 화면에 추가</b></li>
            </ol>

          </article>
        </section>
        <section className="download-security">
          <ShieldCheck />
          <div>
            <h2>설치 보안 안내</h2>
            <p>사용자용 앱은 웹 앱(PWA)으로만 배포합니다. 보안 기능을 해제하거나 외부 APK를 설치할 필요가 없습니다.<br/>단, 설치 시 앱 보안 검사가 실시될 수 있습니다. 이때에도 보안 기능을 해제하지 말고 검사 실행하기 버튼을 누르시면 됩니다.</p>
          </div>
        </section>
      </div>
      <QuickNav shortcuts={accountShortcuts(profile, config)} />
    </main>
  );
}

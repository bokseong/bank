import { base, githubProvider, googleProvider } from "../app/shared";

export function ProviderButtons({ busy, onProvider, mode }) {
  return (
    <>
      <div className="divider">
        <span>또는</span>
      </div>
      <div className="provider-buttons">
        <button
          type="button"
          className="provider google"
          aria-label={`Google로 ${mode}`}
          title={`Google로 ${mode}`}
          disabled={busy}
          onClick={() => onProvider(googleProvider)}
        >
          <img src={base + "icons/login-google.svg"} alt="" width="24" height="24" />
        </button>
        <button
          type="button"
          className="provider github"
          aria-label={`GitHub로 ${mode}`}
          title={`GitHub로 ${mode}`}
          disabled={busy}
          onClick={() => onProvider(githubProvider)}
        >
          <img src={base + "icons/login-github.svg"} alt="" width="24" height="24" />
        </button>
      </div>
    </>
  );
}

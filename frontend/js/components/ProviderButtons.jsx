import { Github } from "lucide-react";
import { githubProvider, googleProvider } from "../app/shared";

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
          disabled={busy}
          onClick={() => onProvider(googleProvider)}
        >
          <b>G</b>Google로 {mode}
        </button>
        <button
          type="button"
          className="provider github"
          disabled={busy}
          onClick={() => onProvider(githubProvider)}
        >
          <Github aria-hidden="true" size={19} strokeWidth={2.2} />GitHub로 {mode}
        </button>
      </div>
    </>
  );
}

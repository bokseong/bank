import { ChevronLeft } from "lucide-react";
import { navigateBackWithAnimation } from "../app/shared";

// 하위 화면 공통 상단 막대: 왼쪽 뒤로가기, 가운데 화면 이름.
export function TopBar({ title, fallback, onBack }) {
  return (
    <header className="top-bar">
      <button type="button" className="top-bar-back" onClick={onBack ?? (() => navigateBackWithAnimation(fallback))} aria-label="이전 페이지로 이동" title="뒤로가기">
        <ChevronLeft aria-hidden="true" />
      </button>
      <h1>{title}</h1>
      <div className="top-bar-side" aria-hidden="true" />
    </header>
  );
}

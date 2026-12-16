import React from "react";
import { createRoot } from "react-dom/client";
import { Root } from "./app/App";
import "../css/style.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

// Render immediately with local fonts while the optional web font downloads.
if (import.meta.env.MODE !== "preview") {
  const font = document.createElement("link");
  font.rel = "stylesheet";
  font.href = "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700;800&display=swap";
  font.media = "print";
  font.addEventListener("load", () => { font.media = "all"; }, { once: true });
  document.head.append(font);
}

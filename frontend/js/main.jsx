import React from "react";
import { createRoot } from "react-dom/client";
import { Root } from "./app/App";
import "../css/style.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

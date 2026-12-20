import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadAppearance } from "./ui/appearance-storage";
import { applyAppearanceToDocument } from "./ui/theme-engine";

// D3: apply saved theme/accent/density before the first React paint so a
// persisted Light theme does not flash Dark on startup.
applyAppearanceToDocument(loadAppearance());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

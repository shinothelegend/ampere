import { Buffer } from "buffer";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource/dancing-script/700";
import "./index.css";

// stellar-sdk expects Node's Buffer for some XDR helpers.
globalThis.Buffer ??= Buffer;

// Installable as an app on phones and desktops: the service worker keeps a copy of the shell for offline starts.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

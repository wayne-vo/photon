import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/api";
import { App } from "./App";
import { reloadForNewVersion } from "@/components/ErrorBoundary";
import { handleComposeHash, handleLinkClicks } from "@/lib/links";
import { installScrollbars } from "@/lib/scrollbars";
import { installKeyboard } from "@/lib/keyboard";
import { installHistoryRoot } from "@/lib/historyRoot";
import "./index.css";

installScrollbars();
installKeyboard();
// Before the router: its popstate listener must come second (see lib/historyRoot.ts).
installHistoryRoot();

// Vite reports chunks that vanished after an update; load the new version instead of failing.
window.addEventListener("vite:preloadError", (e) => {
  if (reloadForNewVersion()) e.preventDefault();
});

// The app has a fixed scale. iOS Safari ignores user-scalable=no, so block pinch zoom there directly.
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false },
);

// Links that leave Photon open in the browser chosen in Mail settings (iPhone/iPad).
handleLinkClicks(document);
handleComposeHash();

// Offline shell: the app opens without network and shows the last loaded lists (public/sw.js).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { autoUpdate } from "./auto-update.ts";
import "./styles.css";
import { App } from "./ui/App.tsx";

const sw = import.meta.env.PROD && "serviceWorker" in navigator ? navigator.serviceWorker : null;
const updates = autoUpdate({
  controller: () => sw?.controller ?? null,
  now: Date.now,
  update: () =>
    void sw
      ?.getRegistration()
      .then((r) => r?.update())
      .catch(() => {}),
  reload: () => location.reload(),
  later: (run, ms) => void setTimeout(run, ms),
  storage: () => sessionStorage,
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App onScreen={updates.show} />
  </StrictMode>,
);

if (sw) {
  sw.addEventListener("controllerchange", updates.controllerChanged);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && updates.check());
  window.addEventListener("load", () => void sw.register("/sw.js").then(updates.check));
}

import { useEffect, useReducer, useRef } from "react";
import { NO_READS, progressView, stepReads, type ProgressView } from "../progress.ts";
import { fetchProgress, type Auth } from "../server.ts";

/**
 * GET /api/progress, kept in memory only. While `open` and signed in, it is read once on open when online, and again
 * each time the device comes back online. The last answer stays across closing and opening, so Progress shows it at
 * once and then refreshes. Reads are numbered across opens, so an older one never replaces a newer one.
 */
export const useProgress = (auth: Auth, open: boolean): ProgressView => {
  const [state, dispatch] = useReducer(stepReads, NO_READS);
  const reads = useRef(0);
  useEffect(() => {
    if (!open || auth.kind !== "signed-in") return;
    let live = true;
    const read = () => {
      if (!navigator.onLine) return dispatch({ kind: "offline", auth });
      const mine = ++reads.current;
      dispatch({ kind: "start", auth });
      void fetchProgress().then((body) => live && dispatch({ kind: "answer", auth, read: mine, body }));
    };
    read();
    window.addEventListener("online", read);
    return () => {
      live = false;
      window.removeEventListener("online", read);
      dispatch({ kind: "close" });
    };
  }, [auth, open]);
  return progressView(state, auth);
};

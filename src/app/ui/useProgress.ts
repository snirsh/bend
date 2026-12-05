import { useEffect, useRef, useState } from "react";
import { parseProgress, type Progress } from "../progress.ts";
import { land, shownFor, type Landed } from "../reads.ts";
import { fetchProgress, type Auth } from "../server.ts";

/**
 * GET /api/progress, kept in memory only. While `open` and signed in, it is read once on open when online, and again
 * each time the device comes back online. The last answer stays across closing and opening, so Progress shows it at
 * once and then refreshes. Reads are numbered across opens, so `land` never lets an older one replace a newer one.
 * Null until an answer landed under this sign-in.
 */
export const useProgress = (auth: Auth, open: boolean): Progress | null => {
  const [state, setState] = useState<Landed<Progress> | null>(null);
  const reads = useRef(0);
  useEffect(() => {
    if (!open || auth.kind !== "signed-in") return;
    let live = true;
    const read = () => {
      if (!navigator.onLine) return;
      const mine = ++reads.current;
      void fetchProgress().then((body) => live && setState((now) => land(now, auth, mine, body, parseProgress)));
    };
    read();
    window.addEventListener("online", read);
    return () => {
      live = false;
      window.removeEventListener("online", read);
    };
  }, [auth, open]);
  return shownFor(state, auth);
};

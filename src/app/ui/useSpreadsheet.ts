import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSpreadsheet, type Auth } from "../server.ts";
import { parseSpreadsheet, type SheetState, type Spreadsheet } from "../spreadsheet.ts";
import type { Store } from "../storage.ts";

const NONE: Spreadsheet = { sessions: [], truncated: false };

/**
 * The spreadsheet history for Progress, apart from the sync: it is read when `open` turns true while signed in and online,
 * when the device comes back online while `open`, and on `retry`, never on the sync's triggers, so it never holds up a read or a send. The last answer that read is kept as
 * one stored copy, replaced whole, so Progress shows it offline and signed out. A failure leaves that copy and only sets
 * `state` to "failed".
 */
export const useSpreadsheet = (store: Store | null, auth: Auth, open: boolean) => {
  const [sheets, setSheets] = useState(NONE);
  const [state, setState] = useState<SheetState>("idle");
  const reads = useRef(0);

  useEffect(() => {
    if (!store) return;
    void store.loadSpreadsheet().then(
      (stored) => stored && setSheets((now) => (now === NONE ? stored : now)),
      () => undefined,
    );
  }, [store]);

  const read = useCallback(() => {
    if (auth.kind !== "signed-in" || !navigator.onLine) return;
    const mine = ++reads.current;
    setState("loading");
    void fetchSpreadsheet().then((body) => {
      if (mine !== reads.current) return;
      const answer = parseSpreadsheet(body);
      if (!answer) return setState("failed");
      setSheets(answer);
      setState("loaded");
      // A copy that could not be stored, such as with storage full, costs only the offline view: what was read shows.
      void store?.saveSpreadsheet(body).catch(() => undefined);
    });
  }, [auth.kind, store]);

  useEffect(() => {
    if (!open) return;
    read();
    window.addEventListener("online", read);
    return () => window.removeEventListener("online", read);
  }, [open, read]);

  return { sheets: sheets.sessions, truncated: sheets.truncated, state, retry: read };
};

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSpreadsheet, type Auth } from "../server.ts";
import { parseSpreadsheet, type SheetState, type Spreadsheet } from "../spreadsheet.ts";
import type { Store } from "../storage.ts";

const NONE: Spreadsheet = { sessions: [], truncated: false };

/**
 * The spreadsheet history for Progress and for start weights, apart from the sync: it is read once the store is open while
 * signed in and online, when `open` turns true, when the device comes back online while `open`, and on `retry`, never on
 * the sync's triggers, so it never holds up a read or a send. The last answer that read is kept as
 * one stored copy, replaced whole, so Progress shows it offline and signed out. A failed read leaves that copy and only sets
 * `state` to "failed"; a copy that could not be stored sets it to "unsaved".
 */
export const useSpreadsheet = (store: Store | null, auth: Auth, open: boolean) => {
  const [cached, setCached] = useState(false);
  const [sheets, setSheets] = useState(NONE);
  const [state, setState] = useState<SheetState>("idle");
  const reads = useRef(0);

  const read = useCallback(() => {
    if (auth.kind !== "signed-in" || !navigator.onLine) return;
    const mine = ++reads.current;
    setState("loading");
    void fetchSpreadsheet().then((body) => {
      if (mine !== reads.current) return;
      const answer = parseSpreadsheet(body);
      if (!answer) return setState("failed");
      setSheets(answer);
      // What was read shows either way. A copy that could not be stored, such as with storage full, is said, so Retry can
      // store it, since offline the screen would show an older copy.
      void (store ? store.saveSpreadsheet(body) : Promise.resolve()).then(
        () => mine === reads.current && setState("loaded"),
        () => mine === reads.current && setState("unsaved"),
      );
    });
  }, [auth.kind, store]);

  // Once the store is open: the stored copy, and a read while signed in, so a move only the spreadsheet logged starts from
  // its weight there. A read that lands first keeps its answer over the stored copy.
  useEffect(() => {
    if (!store) return;
    void store
      .loadSpreadsheet()
      .then(
        (stored) => stored && setSheets((now) => (now === NONE ? stored : now)),
        () => undefined,
      )
      .finally(() => setCached(true));
    read();
  }, [store, read]);

  useEffect(() => {
    if (!open) return;
    read();
    window.addEventListener("online", read);
    return () => window.removeEventListener("online", read);
  }, [open, read]);

  return { cached, sheets: sheets.sessions, truncated: sheets.truncated, answer: sheets, state, retry: read };
};

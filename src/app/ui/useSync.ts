import { useCallback, useEffect, useRef, useState } from "react";
import type { LoggedSession } from "../../engine/types.ts";
import type { SheetSession } from "../history-sync.ts";
import { fetchHistoryPage, sendSessions, type Auth } from "../server.ts";
import type { Store } from "../storage.ts";
import { syncRunner, type SyncStatus, type SyncTrigger } from "../sync.ts";

const NO_SHEETS: readonly SheetSession[] = [];

/**
 * Sends finished sessions to the server in the background, then reads the sessions this device does not have: once signed
 * in with the store open, when the device comes back online, when a new service worker takes over, on `sync()`, and on a
 * wake: the app back into view, back from the back-forward cache, or focused. Nothing waits on it: the sessions stay in
 * IndexedDB and the next trigger tries again. `syncRunner` holds the one-run-at-a-time rule and throttles wakes, and its
 * `status` says how the last read went. `onHistory` gets the stored history after each run that read from the server, and
 * `sheets` holds the spreadsheet sessions stored here, which only Progress shows.
 */
export const useSync = (store: Store | null, auth: Auth, onSignedOut: () => void, onHistory: (history: readonly LoggedSession[]) => void) => {
  const [synced, setSynced] = useState<ReadonlySet<string>>(() => new Set());
  const [status, setStatus] = useState<SyncStatus>({ kind: "idle" });
  const [sheets, setSheets] = useState(NO_SHEETS);
  // A run reads these when it starts, not from the render that set up its trigger.
  const latest = useRef({ store, auth, onSignedOut, onHistory });
  useEffect(() => {
    latest.current = { store, auth, onSignedOut, onHistory };
  });

  // Keys only ever join the set, so a load that lands after a run cannot take one away. The same set when nothing is
  // new, so a run with nothing to send renders nothing.
  const learn = useCallback((keys: ReadonlySet<string>) => setSynced((known) => ([...keys].every((key) => known.has(key)) ? known : new Set([...known, ...keys]))), []);
  // Spreadsheet sessions are only ever added, so the longer list is the newer one, whatever order two loads land in.
  const loadSheets = useCallback(
    (from: Store) =>
      void from.loadSheets().then(
        (stored) => setSheets((now) => (stored.length > now.length ? stored : now)),
        () => undefined,
      ),
    [],
  );

  const [run] = useState(() =>
    syncRunner({
      now: () => ({ store: latest.current.store, auth: latest.current.auth, online: navigator.onLine }),
      send: sendSessions,
      fetchPage: fetchHistoryPage,
      learn,
      pulled: (history) => latest.current.onHistory(history),
      sheetsPulled: () => {
        if (latest.current.store) loadSheets(latest.current.store);
      },
      onSignedOut: () => latest.current.onSignedOut(),
      status: setStatus,
      clock: Date.now,
    }),
  );
  const sync = useCallback((trigger?: SyncTrigger) => void run(trigger), [run]);

  useEffect(() => {
    if (!store) return;
    void store.loadSyncedKeys().then(learn, () => undefined);
    loadSheets(store);
  }, [store, learn, loadSheets]);

  useEffect(() => {
    if (store && auth.kind === "signed-in") sync();
  }, [store, auth.kind, sync]);

  useEffect(() => {
    const now = () => sync();
    const wake = () => document.visibilityState === "visible" && sync("wake");
    const restored = (e: PageTransitionEvent) => e.persisted && wake();
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
    window.addEventListener("online", now);
    window.addEventListener("pageshow", restored);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    sw?.addEventListener("controllerchange", now);
    return () => {
      window.removeEventListener("online", now);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      sw?.removeEventListener("controllerchange", now);
    };
  }, [sync]);

  return { synced, sync, status, sheets };
};

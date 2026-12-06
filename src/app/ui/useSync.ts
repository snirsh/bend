import { useCallback, useEffect, useRef, useState } from "react";
import type { LoggedSession } from "../../engine/types.ts";
import { fetchHistoryPage, sendSessions, type Auth } from "../server.ts";
import type { Store } from "../storage.ts";
import { syncRunner } from "../sync.ts";

/**
 * Sends finished sessions to the server in the background, then reads the sessions this device does not have: once signed
 * in with the store open, when the device comes back online or the app back into view, and on `sync()`. Nothing waits on it
 * and no failure shows: the sessions stay in IndexedDB and the next trigger tries again. `syncRunner` holds the
 * one-run-at-a-time rule. `onHistory` gets the stored history after each run that read from the server.
 */
export const useSync = (store: Store | null, auth: Auth, onSignedOut: () => void, onHistory: (history: readonly LoggedSession[]) => void) => {
  const [synced, setSynced] = useState<ReadonlySet<string>>(() => new Set());
  // A run reads these when it starts, not from the render that set up its trigger.
  const latest = useRef({ store, auth, onSignedOut, onHistory });
  useEffect(() => {
    latest.current = { store, auth, onSignedOut, onHistory };
  });

  // Keys only ever join the set, so a load that lands after a run cannot take one away. The same set when nothing is
  // new, so a run with nothing to send renders nothing.
  const learn = useCallback((keys: ReadonlySet<string>) => setSynced((known) => ([...keys].every((key) => known.has(key)) ? known : new Set([...known, ...keys]))), []);

  const [run] = useState(() =>
    syncRunner({
      now: () => ({ store: latest.current.store, auth: latest.current.auth, online: navigator.onLine }),
      send: sendSessions,
      fetchPage: fetchHistoryPage,
      learn,
      pulled: (history) => latest.current.onHistory(history),
      onSignedOut: () => latest.current.onSignedOut(),
    }),
  );
  const sync = useCallback(() => void run(), [run]);

  useEffect(() => {
    if (store) void store.loadSyncedKeys().then(learn, () => undefined);
  }, [store, learn]);

  useEffect(() => {
    if (store && auth.kind === "signed-in") sync();
  }, [store, auth.kind, sync]);

  useEffect(() => {
    const wake = () => document.visibilityState === "visible" && sync();
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sync]);

  return { synced, sync };
};

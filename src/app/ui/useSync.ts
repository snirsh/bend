import { useCallback, useEffect, useRef, useState } from "react";
import { sendSessions, type Auth } from "../server.ts";
import type { Store } from "../storage.ts";
import { syncPending } from "../sync.ts";

/**
 * Sends finished sessions to the server in the background: once signed in with the store open, when the device comes back
 * online or the app back into view, and on `sync()`. One run at a time, and a trigger during a run runs it again once it
 * ends, so a session finished mid-run is sent. Nothing waits on it and no failure shows: the sessions stay in IndexedDB
 * and the next trigger tries again. A 401 calls `onSignedOut`.
 */
export const useSync = (store: Store | null, auth: Auth, onSignedOut: () => void) => {
  const [synced, setSynced] = useState<ReadonlySet<string>>(() => new Set());
  // A run reads these when it starts, not from the render that set up its trigger.
  const latest = useRef({ store, auth, onSignedOut });
  useEffect(() => {
    latest.current = { store, auth, onSignedOut };
  });
  const running = useRef(false);
  const again = useRef(false);

  // Keys only ever join the set, so a load that lands after a run cannot take one away.
  // The same set when nothing is new, so a run with nothing to send renders nothing.
  const learn = useCallback((keys: ReadonlySet<string>) => setSynced((known) => ([...keys].every((key) => known.has(key)) ? known : new Set([...known, ...keys]))), []);

  const sync = useCallback(() => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        do {
          again.current = false;
          const { store, auth } = latest.current;
          if (!store || auth.kind !== "signed-in" || !navigator.onLine) return;
          const run = await syncPending(store, sendSessions);
          learn(run.synced);
          if (run.delivery === "signed-out") {
            latest.current.onSignedOut();
            return;
          }
        } while (again.current);
      } catch {
        // Storage failed. The sessions are still stored, and the next trigger tries again.
      } finally {
        running.current = false;
      }
    })();
  }, [learn]);

  useEffect(() => {
    if (store) void store.loadSyncedKeys().then(learn, () => undefined);
  }, [store, learn]);

  useEffect(() => {
    if (store && auth.kind === "signed-in") sync();
  }, [store, auth.kind, sync]);

  useEffect(() => {
    const wake = () => document.visibilityState === "visible" && sync();
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sync]);

  return { synced, sync };
};

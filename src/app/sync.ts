import type { LoggedSession } from "../engine/types.ts";
import type { Auth } from "./server.ts";
import { sessionKey } from "./backup.ts";
import { pullHistory, type HistoryStore, type PageAnswer } from "./history-sync.ts";
import { pendingSessions } from "./outbox.ts";
import type { Store } from "./storage.ts";
import { today } from "./today.ts";

/** What became of one request to POST /api/sessions. */
export type Delivery = "stored" | "signed-out" | "unprovisioned" | "refused" | "failed";

/** The server's replies (server/app.ts). A duplicate is a session the server has, so 409 counts as stored. */
const DELIVERY: Readonly<Record<number, Delivery>> = {
  200: "stored",
  409: "stored",
  401: "signed-out",
  503: "unprovisioned",
  400: "refused",
  403: "refused",
  413: "refused",
  415: "refused",
};

/** Any status the table does not name is "failed", and the next run tries again. */
export const deliveryOf = (status: number): Delivery => DELIVERY[status] ?? "failed";

/** Sessions per request, so a long stretch offline never becomes one huge request. */
const BATCH = 25;

type PushStore = Pick<Store, "loadHistory" | "loadSyncedKeys" | "markSynced">;

export type SyncStore = PushStore & HistoryStore;

export type SyncRun = { readonly delivery: Delivery | "nothing"; readonly synced: ReadonlySet<string> };

/**
 * Sends the sessions the server has not acknowledged, in local order and in batches, starting from what is stored now.
 * A batch is marked synced only once the server stored it, and the run stops at the first batch it did not. A re-run after
 * a crash at any point resends the same sessions with the same client keys, and the server skips the ones it has.
 */
export const syncPending = async (store: PushStore, send: (sessions: readonly LoggedSession[]) => Promise<number>): Promise<SyncRun> => {
  const [local, stored] = await Promise.all([store.loadHistory(), store.loadSyncedKeys()]);
  const synced = new Set(stored);
  const pending = pendingSessions(local, stored);
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    const delivery = await send(batch).then(deliveryOf, (): Delivery => "failed");
    if (delivery !== "stored") return { delivery, synced };
    const keys = batch.map(sessionKey);
    await store.markSynced(keys);
    for (const key of keys) synced.add(key);
  }
  return { delivery: pending.length > 0 ? "stored" : "nothing", synced };
};

/** What a run reads when it starts, from the app as it is now rather than when the trigger was set up. */
export type SyncNow = {
  readonly store: SyncStore | null;
  /** The app's auth state as it is held, the same value until it changes: a new value is a new sign-in or sign-out. */
  readonly auth: Auth;
  readonly online: boolean;
};

/**
 * Where reading the server's history stands, for the screen to say so. "idle" before a run read anything; "loading" while a
 * run reads and none has finished since the last failure; "ok" once a read finished, `complete` unless it stopped to wait for
 * a session dated ahead or at the page cap; "signed-out" when the server answered 401; "failed" when no answer came or it
 * could not be stored; "offline" when a run could not start for want of a network.
 */
export type SyncStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ok"; readonly complete: boolean }
  | { readonly kind: "signed-out" }
  | { readonly kind: "failed" }
  | { readonly kind: "offline" };

/**
 * A wake (the app back into view, back from the back-forward cache, or focused) within this long of a run that read
 * everything and left nothing to send starts no run. After any other run it starts one.
 */
export const WAKE_EVERY_MS = 10_000;

/**
 * A wake this soon after a run's read started is the same coming back as the one that started it: the browser sends
 * visibilitychange, focus and pageshow as separate tasks, so they land a few milliseconds apart.
 */
const SAME_WAKE_MS = 1_000;

export type SyncDeps = {
  readonly now: () => SyncNow;
  readonly send: (sessions: readonly LoggedSession[]) => Promise<number>;
  /** One page of GET /api/sessions after `after`. Rejects when there is no answer. */
  readonly fetchPage: (after: number) => Promise<PageAnswer>;
  /** The keys the server has acknowledged after each run. */
  readonly learn: (synced: ReadonlySet<string>) => void;
  /** The stored history after each run that read from the server. */
  readonly pulled: (history: readonly LoggedSession[]) => void;
  readonly onSignedOut: () => void;
  /** Each change of SyncStatus. */
  readonly status: (status: SyncStatus) => void;
  /** Milliseconds, for the wake throttle. */
  readonly clock: () => number;
};

/** What starts a run: "wake" is the app coming back into view or focus, which WAKE_EVERY_MS throttles; anything else always runs. */
export type SyncTrigger = "wake" | "now";

/**
 * One run at a time, only while signed in and online. A run reads what the server has that this device has not
 * (pullHistory), then, once that read is complete, sends what is pending. A trigger during a run runs it again once it ends,
 * so a session finished mid-run is sent; a wake during a run runs it again only if the run was not clean or the wake came
 * after its read started. The returned promise settles when the run that covers this trigger ends, and never rejects: a
 * storage failure leaves the sessions stored for the next trigger. A 401 calls `onSignedOut` only while the sign-in the run
 * started with is still current. Each sign-in is a new `auth` value, so a 401 for a cookie that was replaced while its
 * request was in flight leaves the new sign-in alone, and the run goes again for it. Every outcome is reported as a
 * SyncStatus, so a failure is never silent.
 */
export const syncRunner = (deps: SyncDeps): ((trigger?: SyncTrigger) => Promise<void>) => {
  // `busy` is cleared in the loop's finally, which runs before `loop()` returns when the run ends without awaiting.
  let busy = false;
  let current: Promise<void> = Promise.resolve();
  let again = false;
  let status: SyncStatus = { kind: "idle" };
  let quietUntil = Number.NEGATIVE_INFINITY;
  // When the last wake during a run came, and when that run's read started: a wake after the read started may have news.
  let wokeAt: number | null = null;
  let readFrom = Number.NEGATIVE_INFINITY;
  // Only a change is reported, so a run that ends as the last did renders nothing.
  const report = (next: SyncStatus) => {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    deps.status(next);
  };
  const loop = async () => {
    try {
      do {
        again = false;
        quietUntil = Number.NEGATIVE_INFINITY;
        readFrom = deps.clock();
        try {
          const { store, auth, online } = deps.now();
          if (!store || auth.kind !== "signed-in") return;
          if (!online) return report({ kind: "offline" });
          const on = () => {
            const current = deps.now();
            return current.auth.kind === "signed-in" && current.online;
          };
          // A read after one that finished keeps saying what is loaded, rather than loading again on every wake.
          if (status.kind !== "ok") report({ kind: "loading" });
          // Read first, and send only after a complete read: every session the server has is then marked synced here, so a
          // copy of it that came in another way, such as a backup import, is never sent back. A failed or partial read waits
          // for the next trigger to send.
          const pull = await pullHistory(store, (after) => (on() ? deps.fetchPage(after) : Promise.resolve(null)), today());
          if (pull.kind === "complete" || pull.kind === "partial") deps.pulled(pull.history);
          let signedOut = pull.kind === "signed-out";
          const read = pull.kind === "complete" || (pull.kind === "partial" && !pull.failed);
          if (!signedOut) report(read ? { kind: "ok", complete: pull.kind === "complete" } : { kind: "failed" });
          if (pull.kind === "complete") {
            const run = await syncPending(store, (batch) => (on() ? deps.send(batch) : Promise.reject(new Error("sync stopped"))));
            deps.learn(run.synced);
            signedOut = run.delivery === "signed-out";
            if (run.delivery === "stored" || run.delivery === "nothing") quietUntil = deps.clock() + WAKE_EVERY_MS;
          }
          if (signedOut) {
            if (deps.now().auth === auth) {
              report({ kind: "signed-out" });
              deps.onSignedOut();
              return;
            }
            again = true;
          }
        } catch {
          // Storage failed and the sessions are still stored. A trigger that came during this run still runs; with none,
          // the next trigger tries again.
          report({ kind: "failed" });
        }
        if (wokeAt !== null) {
          if (quietUntil === Number.NEGATIVE_INFINITY || wokeAt > readFrom + SAME_WAKE_MS) again = true;
          wokeAt = null;
        }
      } while (again);
    } finally {
      busy = false;
      wokeAt = null;
    }
  };
  return (trigger = "now") => {
    if (trigger === "wake" && deps.clock() < quietUntil) return current;
    if (busy) {
      // A wake adds nothing to send. The run under way covers it, unless that run was not clean or the wake came after its
      // read started, when it runs once more.
      if (trigger === "wake") wokeAt = deps.clock();
      else again = true;
      return current;
    }
    busy = true;
    current = loop();
    return current;
  };
};

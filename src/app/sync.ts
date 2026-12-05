import type { LoggedSession } from "../engine/types.ts";
import { sessionKey } from "./backup.ts";
import { pendingSessions } from "./outbox.ts";
import type { Store } from "./storage.ts";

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

export type SyncStore = Pick<Store, "loadHistory" | "loadSyncedKeys" | "markSynced">;

export type SyncRun = { readonly delivery: Delivery | "nothing"; readonly synced: ReadonlySet<string> };

/**
 * Sends the sessions the server has not acknowledged, in local order and in batches, starting from what is stored now.
 * A batch is marked synced only once the server stored it, and the run stops at the first batch it did not. A re-run after
 * a crash at any point resends the same sessions with the same client keys, and the server skips the ones it has.
 */
export const syncPending = async (store: SyncStore, send: (sessions: readonly LoggedSession[]) => Promise<number>): Promise<SyncRun> => {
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

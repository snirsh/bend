import type { LoggedSession } from "../engine/types.ts";
import { sessionKey } from "./backup.ts";
import { isRecord } from "./reads.ts";
import { nextStored, parseStoredPlan, planOf, type ActivePlan } from "./trainer-plan.ts";
import type { InProgress } from "./workout.ts";

const DB_NAME = "bend";
const SESSIONS = "sessions";
const STATE = "state";
const IN_PROGRESS = "inProgress";
const SYNCED_KEYS = "syncedKeys";
const TRAINER_PLAN = "trainerPlan";
const PLAN_NAMES = "planNames";

export type Store = {
  /** Every stored session, in the order it was added. */
  loadHistory(): Promise<LoggedSession[]>;
  /** Appends sessions that are not already stored. Duplicates in the same call are stored once. */
  addSessions(sessions: readonly LoggedSession[]): Promise<void>;
  loadInProgress(): Promise<InProgress | null>;
  saveInProgress(workout: InProgress): Promise<void>;
  clearInProgress(): Promise<void>;
  /** Adds the session and clears the workout in progress in one transaction. An identical stored session is not added twice. */
  finishSession(session: LoggedSession): Promise<void>;
  /** The client keys the server has acknowledged. */
  loadSyncedKeys(): Promise<ReadonlySet<string>>;
  /** Adds keys to the stored set. Adding a key twice changes nothing, and sessions are never touched. */
  markSynced(keys: readonly string[]): Promise<void>;
  /** The newest trainer plan a feed read gave, or null when none has, or the last read had none. */
  loadPlan(): Promise<ActivePlan | null>;
  /**
   * Records what a successful feed read says, in one transaction with the read of what is stored, so every tab keeps the
   * newest answer (see nextStored). Resolves with the plan stored after it.
   */
  offerPlan(answer: ActivePlan | null): Promise<ActivePlan | null>;
  /** The name of every move in a trainer plan stored on this device, by id, so history keeps them after the plan changes. */
  loadPlanNames(): Promise<ReadonlyMap<string, string>>;
};

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const committed = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });

/** Runs `work` in one transaction and resolves with its result once the transaction commits. */
const transact = async <T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T> | T): Promise<T> => {
  // "strict": a write counts as committed only once it is on disk, so a killed app keeps it.
  const tx = db.transaction(stores, mode, { durability: mode === "readwrite" ? "strict" : "default" });
  const finished = committed(tx);
  try {
    const result = await work(tx);
    await finished;
    return result;
  } catch (e) {
    try {
      tx.abort();
    } catch {
      // Already finished or aborted.
    }
    await finished.catch(() => undefined);
    throw e;
  }
};

export const openStore = async (idb: IDBFactory = globalThis.indexedDB): Promise<Store> => {
  const request = idb.open(DB_NAME, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(SESSIONS, { autoIncrement: true });
    request.result.createObjectStore(STATE);
  };
  const db = await done(request);

  const loadHistory = () => transact(db, [SESSIONS], "readonly", (tx) => done(tx.objectStore(SESSIONS).getAll() as IDBRequest<LoggedSession[]>));

  return {
    loadHistory,
    addSessions: (sessions) =>
      transact(db, [SESSIONS], "readwrite", async (tx) => {
        const store = tx.objectStore(SESSIONS);
        const stored = await done(store.getAll() as IDBRequest<LoggedSession[]>);
        const seen = new Set(stored.map(sessionKey));
        for (const s of sessions) {
          const key = sessionKey(s);
          if (seen.has(key)) continue;
          seen.add(key);
          await done(store.add(s));
        }
      }),
    loadInProgress: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const value = await done(tx.objectStore(STATE).get(IN_PROGRESS) as IDBRequest<InProgress | undefined>);
        return value ?? null;
      }),
    saveInProgress: (workout) =>
      transact(db, [STATE], "readwrite", (tx) => {
        tx.objectStore(STATE).put(workout, IN_PROGRESS);
      }),
    clearInProgress: () =>
      transact(db, [STATE], "readwrite", (tx) => {
        tx.objectStore(STATE).delete(IN_PROGRESS);
      }),
    finishSession: (session) =>
      transact(db, [SESSIONS, STATE], "readwrite", async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const stored = await done(sessions.getAll() as IDBRequest<LoggedSession[]>);
        const key = sessionKey(session);
        if (!stored.some((s) => sessionKey(s) === key)) await done(sessions.add(session));
        await done(tx.objectStore(STATE).delete(IN_PROGRESS));
      }),
    loadSyncedKeys: () =>
      transact(db, [STATE], "readonly", async (tx) => new Set(await done(tx.objectStore(STATE).get(SYNCED_KEYS) as IDBRequest<string[] | undefined>))),
    // Read and write in one transaction, so two runs marking at once both land.
    markSynced: (keys) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        const state = tx.objectStore(STATE);
        const stored = await done(state.get(SYNCED_KEYS) as IDBRequest<string[] | undefined>);
        state.put([...new Set([...(stored ?? []), ...keys])], SYNCED_KEYS);
      }),
    loadPlan: () => transact(db, [STATE], "readonly", async (tx) => planOf(parseStoredPlan(await done(tx.objectStore(STATE).get(TRAINER_PLAN))))),
    offerPlan: (answer) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        const state = tx.objectStore(STATE);
        const stored = parseStoredPlan(await done(state.get(TRAINER_PLAN)));
        const next = nextStored(stored, answer);
        if (!next) return planOf(stored);
        state.put(next, TRAINER_PLAN);
        if (next.kind === "plan") {
          const names: unknown = await done(state.get(PLAN_NAMES));
          state.put({ ...(isRecord(names) ? names : {}), ...Object.fromEntries(next.plan.plan.catalog.map((e) => [e.id, e.name])) }, PLAN_NAMES);
        }
        return planOf(next);
      }),
    loadPlanNames: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const stored: unknown = await done(tx.objectStore(STATE).get(PLAN_NAMES));
        return new Map(isRecord(stored) ? Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === "string") : []);
      }),
  };
};

import type { LoggedSession } from "../engine/types.ts";
import { sessionKey } from "./backup.ts";
import { historyOrder, type FetchedPage } from "./history-sync.ts";
import { isRecord } from "./reads.ts";
import { parseSpreadsheet, type Spreadsheet } from "./spreadsheet.ts";
import { storedPlan, type ActivePlan, type StoredPlan } from "./trainer-plan.ts";
import { readInProgress } from "./saved-workout.ts";
import type { InProgress } from "./workout.ts";

const DB_NAME = "bend";
const SESSIONS = "sessions";
const STATE = "state";
const IN_PROGRESS = "inProgress";
const SYNCED_KEYS = "syncedKeys";
const TRAINER_PLAN = "trainerPlan";
const PLAN_NAMES = "planNames";
const SPREADSHEET = "spreadsheet";

export type Store = {
  /** Every stored session: in historyOrder as of the last addFetched, then in the order added. */
  loadHistory(): Promise<LoggedSession[]>;
  /** Appends sessions that are not already stored. Duplicates in the same call are stored once. */
  addSessions(sessions: readonly LoggedSession[]): Promise<void>;
  /** The seq of the last server session this device has read, 0 before the first. */
  loadSessionSeqs(): Promise<ReadonlyMap<string, number>>;
  loadHistoryCursor(): Promise<number>;
  /** The seq of every server row this device is done with, so a later read skips it. */
  loadReadSeqs(): Promise<ReadonlySet<number>>;
  /** The seq of each server row whose key did not decode, which every later read reads again until it is done with. */
  loadRetrySeqs(): Promise<ReadonlySet<number>>;
  /**
   * The last GET /api/sessions/spreadsheet answer that read, or null. It is kept apart from the sessions loadHistory gives,
   * under one key, and each new answer replaces it whole, so it never grows past one answer.
   */
  loadSpreadsheet(): Promise<Spreadsheet | null>;
  /** Replaces the stored spreadsheet answer with `body`, the answer as the server sent it. */
  saveSpreadsheet(body: unknown): Promise<void>;
  /**
   * Stores one page read from the server in one transaction, so a session the server sent is never sent back to it: adds
   * the sessions not already stored, exactly as read, marks every one synced, records each one's seq and the rows read, keeps
   * the history in historyOrder and moves the cursor forward to `cursor`.
   */
  addFetched(page: FetchedPage): Promise<void>;
  /** The workout in progress, a version 1 record read as version 2. Rejects with UnreadableWorkout, leaving the record stored, when it cannot be read. */
  loadInProgress(): Promise<InProgress | null>;
  /**
   * Saves the workout in progress. Given `expected`, the workout this tab last read or wrote (null for none), it saves only
   * while storage still holds that one, compared on the lifter's changes in the same transaction, and otherwise rejects
   * with StaleWorkout and leaves storage as it is.
   */
  saveInProgress(workout: InProgress, expected?: InProgress | null): Promise<void>;
  clearInProgress(): Promise<void>;
  /**
   * Clears the workout in progress only while the stored one is still `workout` (null: none is stored), read and deleted in
   * one transaction, and otherwise rejects with StaleWorkout, so a set or a change another tab saved since is never lost.
   */
  discardIfStill(workout: InProgress | null): Promise<void>;
  /**
   * Adds the session and clears the workout in progress in one transaction. An identical stored session is not added twice.
   * Given `expected`, it rejects with StaleWorkout, storing nothing, unless storage still holds that workout (as saveInProgress).
   */
  finishSession(session: LoggedSession, expected?: InProgress | null): Promise<void>;
  /** The client keys the server has acknowledged. */
  loadSyncedKeys(): Promise<ReadonlySet<string>>;
  /** Adds keys to the stored set. Adding a key twice changes nothing, and sessions are never touched. */
  markSynced(keys: readonly string[]): Promise<void>;
  /** The trainer plan the last successful feed read gave, or null when it had none, or none is stored. Rejects when unreadable. */
  loadPlan(): Promise<ActivePlan | null>;
  /** Stores what a successful feed read says, replacing what any earlier read stored. */
  recordPlan(answer: ActivePlan | null): Promise<void>;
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

const HISTORY_CURSOR = "historyCursor";
const SERVER_SEQS = "serverSeqs";
const READ_SEQS = "readSeqs";
const READ_SEQS_REPAIRED = "readSeqsRepaired";
const RETRY_SEQS = "retrySeqs";

/** The stored workout in progress is not the one this tab last read or wrote: another tab changed it. */
export class StaleWorkout extends Error {
  override readonly name = "StaleWorkout";
}

/** Rejects with StaleWorkout unless storage holds `expected` (null: no workout), compared on the lifter's changes. */
const stillStored = async (tx: IDBTransaction, expected: InProgress | null): Promise<void> => {
  const stored: unknown = await done(tx.objectStore(STATE).get(IN_PROGRESS));
  // A save version this app cannot read is a newer app's, which this tab must not write over or remove.
  if (isRecord(stored) && stored.version !== 1 && stored.version !== 2) throw new StaleWorkout("The saved workout is a newer app's");
  // Only nothing stored is no workout: any other value, a damaged record included, matches no expectation.
  const held = stored === undefined || stored === null ? null : isRecord(stored) ? changes(stored) : undefined;
  if (held === undefined || held !== (expected ? changes(expected) : null)) throw new StaleWorkout("The saved workout changed");
};

/** What the lifter changes in a workout: a stored one and a tab's copy match on these even when the plan was read afresh. */
const changes = (w: Readonly<Record<string, unknown>> | InProgress): string => JSON.stringify([w.prescription, w.order, w.logged, w.tags, w.dropped ?? []]);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

/** The stored seq of each session read from the server, by sessionKey. */
const isSeqs = (v: unknown): v is Readonly<Record<string, number>> => isRecord(v) && Object.values(v).every((n) => typeof n === "number");

const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : []);

/**
 * Once per device: an app before this one recorded a row whose key did not decode as read, so no later run read it again.
 * Every read seq that stored no session moves to the rows to read again, so the next read decodes them again, wherever the
 * cursor is. Spreadsheet rows among them are read past again and recorded once more.
 */
const repairReadSeqs = (db: IDBDatabase) =>
  transact(db, [STATE], "readwrite", async (tx) => {
    const state = tx.objectStore(STATE);
    if ((await done(state.get(READ_SEQS_REPAIRED))) === true) return;
    const read = numbers(await done(state.get(READ_SEQS)));
    const known: unknown = await done(state.get(SERVER_SEQS));
    const stored = new Set(isSeqs(known) ? Object.values(known) : []);
    const lost = read.filter((seq) => !stored.has(seq));
    if (lost.length > 0) {
      state.put(
        read.filter((seq) => stored.has(seq)),
        READ_SEQS,
      );
      state.put([...new Set([...numbers(await done(state.get(RETRY_SEQS))), ...lost])], RETRY_SEQS);
    }
    state.put(true, READ_SEQS_REPAIRED);
  });

export const openStore = async (idb: IDBFactory = globalThis.indexedDB): Promise<Store> => {
  const request = idb.open(DB_NAME, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(SESSIONS, { autoIncrement: true });
    request.result.createObjectStore(STATE);
  };
  const db = await done(request);
  // A repair that fails keeps no flag, so the next load tries again; the app opens either way.
  await repairReadSeqs(db).catch(console.warn);

  const loadSeqs = (key: string) => transact(db, [STATE], "readonly", async (tx) => new Set(numbers(await done(tx.objectStore(STATE).get(key)))));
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
    loadSessionSeqs: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const rows: unknown = await done(tx.objectStore(STATE).get(SERVER_SEQS));
        return new Map(isSeqs(rows) ? Object.entries(rows) : []);
      }),
    loadHistoryCursor: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const stored: unknown = await done(tx.objectStore(STATE).get(HISTORY_CURSOR));
        return typeof stored === "number" ? stored : 0;
      }),
    loadReadSeqs: () => loadSeqs(READ_SEQS),
    loadRetrySeqs: () => loadSeqs(RETRY_SEQS),
    loadSpreadsheet: () => transact(db, [STATE], "readonly", async (tx) => parseSpreadsheet(await done(tx.objectStore(STATE).get(SPREADSHEET)))),
    saveSpreadsheet: (body) =>
      transact(db, [STATE], "readwrite", (tx) => {
        tx.objectStore(STATE).put(body, SPREADSHEET);
      }),
    addFetched: ({ fetched, read, retry, cursor }) =>
      transact(db, [SESSIONS, STATE], "readwrite", async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const state = tx.objectStore(STATE);
        const stored = await done(sessions.getAll() as IDBRequest<LoggedSession[]>);
        const all = [...stored];
        const seen = new Set(stored.map(sessionKey));
        for (const { session } of fetched) {
          const key = sessionKey(session);
          if (seen.has(key)) continue;
          seen.add(key);
          all.push(session);
        }
        const synced = new Set([...strings(await done(state.get(SYNCED_KEYS))), ...fetched.map(({ session }) => sessionKey(session))]);
        state.put([...synced], SYNCED_KEYS);
        const known: unknown = await done(state.get(SERVER_SEQS));
        const seqs = new Map(isSeqs(known) ? Object.entries(known) : []);
        // Two server rows can map to one session. It sits where the first is, so the lowest seq wins, whatever order the
        // pages arrive in, even from a stale read in another tab.
        for (const { session, seq } of fetched) {
          const key = sessionKey(session);
          seqs.set(key, Math.min(seqs.get(key) ?? seq, seq));
        }
        state.put(Object.fromEntries(seqs), SERVER_SEQS);
        const before: unknown = await done(state.get(READ_SEQS));
        state.put([...new Set([...(Array.isArray(before) ? before : []), ...read])], READ_SEQS);
        // A row read again that still does not decode goes to the back, so the next read starts with the others.
        state.put([...numbers(await done(state.get(RETRY_SEQS))).filter((seq) => !read.includes(seq) && !retry.includes(seq)), ...retry], RETRY_SEQS);
        // Rewritten only when a stored session moves; otherwise the new sessions go at the end.
        const ordered = historyOrder(all, seqs, synced);
        if (stored.some((s, i) => s !== ordered[i])) {
          await done(sessions.clear());
          for (const s of ordered) await done(sessions.add(s));
        } else {
          for (const s of ordered.slice(stored.length)) await done(sessions.add(s));
        }
        const last: unknown = await done(state.get(HISTORY_CURSOR));
        state.put(Math.max(typeof last === "number" ? last : 0, cursor), HISTORY_CURSOR);
      }),
    loadInProgress: async () => {
      const stored: unknown = await transact(db, [STATE], "readonly", (tx) => done(tx.objectStore(STATE).get(IN_PROGRESS)));
      return stored === undefined ? null : readInProgress(stored);
    },
    saveInProgress: (workout, expected) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        if (expected !== undefined) await stillStored(tx, expected);
        tx.objectStore(STATE).put(workout, IN_PROGRESS);
      }),
    clearInProgress: () =>
      transact(db, [STATE], "readwrite", (tx) => {
        tx.objectStore(STATE).delete(IN_PROGRESS);
      }),
    discardIfStill: (workout) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        await stillStored(tx, workout);
        tx.objectStore(STATE).delete(IN_PROGRESS);
      }),
    finishSession: (session, expected) =>
      transact(db, [SESSIONS, STATE], "readwrite", async (tx) => {
        if (expected !== undefined) await stillStored(tx, expected);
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
    loadPlan: () => transact(db, [STATE], "readonly", async (tx) => storedPlan(await done(tx.objectStore(STATE).get(TRAINER_PLAN)))),
    recordPlan: (answer) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        const state = tx.objectStore(STATE);
        const record: StoredPlan = answer ? { kind: "plan", plan: answer } : { kind: "none" };
        state.put(record, TRAINER_PLAN);
        if (!answer) return;
        const names: unknown = await done(state.get(PLAN_NAMES));
        state.put({ ...(isRecord(names) ? names : {}), ...Object.fromEntries(answer.plan.catalog.map((e) => [e.id, e.name])) }, PLAN_NAMES);
      }),
    loadPlanNames: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const stored: unknown = await done(tx.objectStore(STATE).get(PLAN_NAMES));
        return new Map(isRecord(stored) ? Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === "string") : []);
      }),
  };
};

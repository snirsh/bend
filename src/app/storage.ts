import type { LoggedSession } from "../engine/types.ts";
import { sessionKey } from "./backup.ts";
import { historyOrder, type FetchedPage, type SheetPage, type SheetSession } from "./history-sync.ts";
import { isRecord } from "./reads.ts";
import { storedPlan, type ActivePlan, type StoredPlan } from "./trainer-plan.ts";
import type { InProgress } from "./workout.ts";

const DB_NAME = "bend";
const SESSIONS = "sessions";
const STATE = "state";
const IN_PROGRESS = "inProgress";
const SYNCED_KEYS = "syncedKeys";
const TRAINER_PLAN = "trainerPlan";
const PLAN_NAMES = "planNames";

export type Store = {
  /** Every stored session: in historyOrder as of the last addFetched, then in the order added. */
  loadHistory(): Promise<LoggedSession[]>;
  /** Appends sessions that are not already stored. Duplicates in the same call are stored once. */
  addSessions(sessions: readonly LoggedSession[]): Promise<void>;
  /** The seq of the last server session this device has read, 0 before the first. */
  loadHistoryCursor(): Promise<number>;
  /** The seq of every server row this device has read, so a later read skips it. */
  loadReadSeqs(): Promise<ReadonlySet<number>>;
  /** The spreadsheet sessions read from the server, in seq order. They are kept apart from the sessions loadHistory gives. */
  loadSheets(): Promise<readonly SheetSession[]>;
  /** The seq of the last server row the spreadsheet read reached, 0 before the first. */
  loadSheetCursor(): Promise<number>;
  /** The spreadsheet rows whose sheet did not read and is not stored yet, with how many times each was read. */
  loadUnreadSheets(): Promise<ReadonlyMap<number, number>>;
  /**
   * Stores one page read from the server in one transaction, so a session the server sent is never sent back to it: adds
   * the sessions not already stored, exactly as read, marks every one synced, records each one's seq and the rows read, keeps
   * the history in historyOrder and moves the cursor forward to `cursor`.
   */
  addFetched(page: FetchedPage): Promise<void>;
  /**
   * Stores one page of spreadsheet rows in a transaction of its own, apart from the app's history: adds the sheets not already
   * stored, counts a read of each unread row and keeps it until its sheet is stored, whatever order pages land in, and moves
   * the spreadsheet cursor forward to `cursor`.
   */
  addSheets(page: SheetPage): Promise<void>;
  loadInProgress(): Promise<InProgress | null>;
  saveInProgress(workout: InProgress): Promise<void>;
  clearInProgress(): Promise<void>;
  /** Adds the session and clears the workout in progress in one transaction. An identical stored session is not added twice. */
  finishSession(session: LoggedSession): Promise<void>;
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
const SHEETS = "sheetSessions";
const SHEET_CURSOR = "sheetCursor";
const SHEET_UNREAD = "sheetUnread";

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

/** The stored seq of each session read from the server, by sessionKey. */
const isSeqs = (v: unknown): v is Readonly<Record<string, number>> => isRecord(v) && Object.values(v).every((n) => typeof n === "number");

export const openStore = async (idb: IDBFactory = globalThis.indexedDB): Promise<Store> => {
  const request = idb.open(DB_NAME, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(SESSIONS, { autoIncrement: true });
    request.result.createObjectStore(STATE);
  };
  const db = await done(request);

  const loadHistory = () => transact(db, [SESSIONS], "readonly", (tx) => done(tx.objectStore(SESSIONS).getAll() as IDBRequest<LoggedSession[]>));
  const loadNumber = (key: string) =>
    transact(db, [STATE], "readonly", async (tx) => {
      const stored: unknown = await done(tx.objectStore(STATE).get(key));
      return typeof stored === "number" ? stored : 0;
    });
  const triesIn = async (state: IDBObjectStore): Promise<Map<number, number>> => {
    const stored: unknown = await done(state.get(SHEET_UNREAD));
    return new Map(isSeqs(stored) ? Object.entries(stored).map(([seq, n]) => [Number(seq), n]) : []);
  };
  const sheetsIn = async (state: IDBObjectStore): Promise<SheetSession[]> => {
    const stored: unknown = await done(state.get(SHEETS));
    return Array.isArray(stored) ? (stored as SheetSession[]) : [];
  };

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
    loadHistoryCursor: () => loadNumber(HISTORY_CURSOR),
    loadReadSeqs: () =>
      transact(db, [STATE], "readonly", async (tx) => {
        const read: unknown = await done(tx.objectStore(STATE).get(READ_SEQS));
        return new Set(Array.isArray(read) ? read.filter((n): n is number => typeof n === "number") : []);
      }),
    loadSheets: () => transact(db, [STATE], "readonly", (tx) => sheetsIn(tx.objectStore(STATE))),
    loadSheetCursor: () => loadNumber(SHEET_CURSOR),
    loadUnreadSheets: () => transact(db, [STATE], "readonly", (tx) => triesIn(tx.objectStore(STATE))),
    addFetched: ({ fetched, read, cursor }) =>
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
    addSheets: ({ sheets, unread, cursor }) =>
      transact(db, [STATE], "readwrite", async (tx) => {
        const state = tx.objectStore(STATE);
        const before = await sheetsIn(state);
        const kept = new Set(before.map(({ seq }) => seq));
        const all = [...before, ...sheets.filter(({ seq }) => !kept.has(seq))].sort((x, y) => x.seq - y.seq);
        state.put(all, SHEETS);
        // A row leaves the unread set only once its sheet is stored, so a stale page that missed it cannot drop it.
        const stored = new Set(all.map(({ seq }) => seq));
        const tries = await triesIn(state);
        for (const seq of unread) tries.set(seq, (tries.get(seq) ?? 0) + 1);
        state.put(Object.fromEntries([...tries].filter(([seq]) => !stored.has(seq))), SHEET_UNREAD);
        const last: unknown = await done(state.get(SHEET_CURSOR));
        state.put(Math.max(typeof last === "number" ? last : 0, cursor), SHEET_CURSOR);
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

import { daysBetween } from "../engine/dates.ts";
import { exerciseId, type CalendarDate, type LoggedExercise, type LoggedSession, type LoggedSet, type SessionLetter, type SessionTag } from "../engine/types.ts";
import { setProblem } from "../engine/validate.ts";
import { sessionKey } from "./backup.ts";
import { plan } from "../plan/plan.ts";
import { dateOrNull, isRecord } from "./reads.ts";
import type { Store } from "./storage.ts";
import { MAX_LOGGED_RIR } from "./workout.ts";

const LETTERS: readonly SessionLetter[] = ["A", "B", "C"];
const TAGS: readonly SessionTag[] = ["rough-night"];

/**
 * The RIR a set without one is read with: the app's own "5+". Progression adds an increment only after sets at RIR 2 or
 * less, so such a set never earns one. It still sets the next weight as any logged set does, so the engine reads spreadsheet
 * sets only for lifts with no app history (forEngine).
 */
export const UNKNOWN_RIR = MAX_LOGGED_RIR;

/** Past this a spreadsheet weight is a typo, such as 800 for 80: no move in the catalog is loaded that heavy. */
export const MAX_SHEET_KG = 500;

/**
 * The spreadsheet stores a dumbbell weight as combined, unless it looks logged per hand, and then it stores no basis. With
 * no basis the two read the same, and the app's own dumbbell weights have no basis either, so no spreadsheet weight for a
 * dumbbell move can be trusted.
 */
const DUMBBELL: ReadonlySet<string> = new Set(plan.catalog.filter((e) => e.equipment === "dumbbell").map((e) => e.id));

/**
 * A session dated after today, by at most this many days, comes from a device ahead of this one (the server takes dates up
 * to today in UTC+14). The cursor waits before it, so a later run reads it once it is not in the future.
 */
const AHEAD_DAYS = 2;

const isLetter = (v: unknown): v is SessionLetter => LETTERS.some((l) => l === v);
const isTag = (v: unknown): v is SessionTag => TAGS.some((t) => t === v);
const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

type Kept = { readonly order: number; readonly exerciseId: string; readonly set: LoggedSet };

/** A weight as GET /api/sessions sends it: numeric text, so it reads back exactly. A number is read as it is. */
const weightOf = (v: unknown): number | null => (typeof v === "string" && v !== "" ? Number(v) : typeof v === "number" ? v : null);

/** A set the engine can read, with its exercise and logged order, or null when the rules below leave it out. */
const keptSet = (raw: unknown, sheet: boolean): Kept | null => {
  if (!isRecord(raw) || raw.done !== true || raw.weightBasis !== null || !isWhole(raw.exerciseOrder)) return null;
  const { exerciseId: id, reps, rir } = raw;
  const weight = weightOf(raw.weight);
  if (typeof id !== "string" || id === "" || weight === null || typeof reps !== "number") return null;
  if (rir !== null && typeof rir !== "number") return null;
  if (sheet && (DUMBBELL.has(id) || weight > MAX_SHEET_KG)) return null;
  const set = { weight, reps, rir: rir ?? UNKNOWN_RIR };
  return setProblem(set) ? null : { order: raw.exerciseOrder, exerciseId: id, set };
};

/**
 * One session of GET /api/sessions (server/history.ts) as engine history, or null when it is left out. A weird imported row
 * must never give a higher or wild target, so the rules only ever drop or hold back:
 *
 * - A session needs a rotation letter. One without (an imported workout whose label is not A, B or C) is left out, so it
 *   cannot move the A/B/C rotation. A lettered session whose sets are all dropped is left out too, so the rotation can
 *   repeat its letter: an empty session would break backup import.
 * - A session dated after today on this device is left out: the engine refuses history that ends after today.
 * - A set is kept only when it is done, names an exercise id, and has a weight and reps within the engine's bounds
 *   (setProblem). Its weight must have no basis: the app logs one weight with none, so a per-hand or combined weight could
 *   halve or double a target.
 * - From the spreadsheet (source import_xlsx), a set of a dumbbell move is dropped (see DUMBBELL), and so is a set above
 *   MAX_SHEET_KG.
 * - A set with no RIR (spreadsheet history) is kept with UNKNOWN_RIR, so it never earns an increment. The store then drops
 *   spreadsheet sets of any lift with app history from what the engine reads (forEngine), so they cannot set its weight.
 * - Exercises keep their logged order and sets their set order. An exercise left with no sets is left out, and so is a
 *   session left with no exercises, or one the server sent without its sets (a spreadsheet session past a bound, or any
 *   session too big to send).
 * - A session from the app (source app, sync or import) is read whole or not at all: if any set breaks a rule, the whole
 *   session is left out, never a cut-down copy with another sessionKey. Its copy on the device that sent it stays, and
 *   the server dedupes a resend of it.
 * - An exercise id the plan does not hold is kept: the engine finds history by the plan's ids, so it never prescribes
 *   from it, and a later plan that adds the move picks it up.
 *
 * A session synced from the app passes every rule unchanged, so it maps back to the session that was sent, with the same
 * sessionKey, and merges with the copy already on the device.
 */
export const fromServer = (raw: unknown, today: CalendarDate): LoggedSession | null => {
  if (!isRecord(raw) || !isLetter(raw.letter) || !Array.isArray(raw.sets) || !Array.isArray(raw.tags)) return null;
  const date = dateOrNull(raw.date);
  if (!date || date > today) return null;
  const sheet = raw.source === "import_xlsx";
  const kept = raw.sets.map((set) => keptSet(set, sheet));
  if (!sheet && kept.includes(null)) return null;
  const groups: { readonly order: number; readonly exerciseId: string; readonly sets: LoggedSet[] }[] = [];
  for (const set of kept) {
    if (!set) continue;
    const last = groups.at(-1);
    if (last && last.order === set.order && last.exerciseId === set.exerciseId) last.sets.push(set.set);
    else groups.push({ order: set.order, exerciseId: set.exerciseId, sets: [set.set] });
  }
  if (groups.length === 0) return null;
  const exercises: LoggedExercise[] = groups.map((g) => ({ exerciseId: exerciseId(g.exerciseId), sets: g.sets }));
  return { date, letter: raw.letter, exercises, tags: raw.tags.filter(isTag) };
};

/** True for a session dated after today. */
const isAfter = (raw: unknown, today: CalendarDate): boolean => {
  const date = isRecord(raw) ? dateOrNull(raw.date) : undefined;
  return !!date && date > today;
};

/**
 * True for a session dated after today by at most AHEAD_DAYS: the cursor waits before it. One dated further ahead is left
 * out and the cursor moves past it. It is not recorded as read, so a later read inside the REREAD window can still find it
 * once its day comes.
 */
const isAhead = (raw: unknown, today: CalendarDate): boolean => {
  const date = isRecord(raw) ? dateOrNull(raw.date) : undefined;
  if (!date) return false;
  const ahead = daysBetween(today, date);
  return ahead > 0 && ahead <= AHEAD_DAYS;
};

type Row = { readonly raw: unknown; readonly seq: number };
type Page = { readonly rows: readonly Row[]; readonly next: number | null };

/** A reply whose seqs are not all above `after` and increasing, or whose `next` is not its last seq, is not read at all. */
const readPage = (body: unknown, after: number): Page | null => {
  if (!isRecord(body) || !Array.isArray(body.sessions)) return null;
  const rows: Row[] = [];
  for (const raw of body.sessions) {
    const seq = isRecord(raw) ? raw.seq : undefined;
    if (!isWhole(seq) || seq <= (rows.at(-1)?.seq ?? after)) return null;
    rows.push({ raw, seq });
  }
  const last = rows.at(-1)?.seq;
  if (body.next === null) return { rows, next: null };
  return last !== undefined && body.next === last ? { rows, next: last } : null;
};

/** A session read from the server, with its seq there and whether it came from the spreadsheet. */
export type Fetched = { readonly session: LoggedSession; readonly seq: number; readonly sheet: boolean };

/** What one page leaves stored: its sessions, the seq of every row it read, mapped or not, and the new cursor. */
export type FetchedPage = { readonly fetched: readonly Fetched[]; readonly read: readonly number[]; readonly cursor: number };

/**
 * At 50 sessions a page, 2,500 sessions a run. A run may also spend up to REREAD pages inside the re-read window, so each run
 * reads at least MAX_PAGES pages past the cursor and the next run goes on from further along.
 */
const MAX_PAGES = 50;

/**
 * Each read starts this many seqs before the cursor. Seqs are given out at insert but can commit out of order, so a session
 * can become visible after one with a higher seq was read. One POST /api/sessions statement takes up to 25 seqs, so this
 * covers two syncs from different devices committing out of order. A spreadsheet import, one large statement, that commits
 * while a device reads is not covered. Rows this device already stored are skipped, so they are never mapped again.
 */
export const REREAD = 50;

export type HistoryStore = Pick<Store, "loadHistory" | "loadHistoryCursor" | "loadReadSeqs" | "addFetched">;

/** One GET /api/sessions request: the status and, for a 200, the body. */
export type PageAnswer = { readonly status: number; readonly body: unknown };

/**
 * How a read ended. Only a complete read lets the run send: a session the server has is then stored and marked synced on
 * this device, so no copy of it is sent back.
 */
export type Pull =
  | { readonly kind: "complete"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "partial"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "failed" }
  | { readonly kind: "signed-out" };

/**
 * Reads the sessions the server has after this device's cursor, less REREAD, page by page, and stores each page with its cursor in one
 * transaction (Store.addFetched), so a crash between pages leaves the cursor at the last stored page. The read is complete
 * at the last page. A session a little ahead of today (isAhead), which the cursor waits before, a failure after a stored
 * page, or the page cap leaves it partial, and a failure before any page is failed. `fetchPage` rejects or resolves null when
 * there is no answer.
 */
export const pullHistory = async (store: HistoryStore, fetchPage: (after: number) => Promise<PageAnswer | null>, today: CalendarDate): Promise<Pull> => {
  const known = await store.loadReadSeqs();
  // A device with no record of what it read reads from the start once, so every row is mapped, and marked, by this build.
  let after = known === null ? 0 : Math.max(0, (await store.loadHistoryCursor()) - REREAD);
  let read = false;
  const stopped = async (): Promise<Pull> => (read ? { kind: "partial", history: await store.loadHistory() } : { kind: "failed" });
  for (let pages = 0; pages < MAX_PAGES + REREAD; pages++) {
    const answer = await fetchPage(after).catch(() => null);
    if (answer?.status === 401) return { kind: "signed-out" };
    const page = answer?.status === 200 ? readPage(answer.body, after) : null;
    if (!page) return stopped();
    read = true;
    // A row stored before is not mapped or dated again, so a later change to the rules or the clock cannot add it twice.
    const fresh = page.rows.filter(({ seq }) => !known?.has(seq));
    const waiting = fresh.find(({ raw }) => isAhead(raw, today))?.seq;
    const before = ({ seq }: Row) => waiting === undefined || seq < waiting;
    const ready = fresh.filter(before);
    const cursor = page.rows.filter(before).at(-1)?.seq;
    if (cursor !== undefined) {
      await store.addFetched({
        fetched: ready.flatMap(({ raw, seq }): Fetched[] => {
          const session = fromServer(raw, today);
          return session ? [{ session, seq, sheet: isRecord(raw) && raw.source === "import_xlsx" }] : [];
        }),
        // A row dated after today maps to nothing yet, so it is not recorded as read: a later read can still find it.
        read: ready.filter(({ raw }) => !isAfter(raw, today)).map(({ seq }) => seq),
        cursor,
      });
    }
    // The sessions after one that waits are not read yet, so the read is not complete.
    if (waiting !== undefined) return stopped();
    if (page.next === null) return { kind: "complete", history: await store.loadHistory() };
    after = page.next;
  }
  return stopped();
};

/**
 * History in the order every device keeps: by date, and on one date the sessions read from the server in seq order (`seqs`,
 * by sessionKey), then sessions sent from here but not read back yet (in `synced`), then sessions only this device has, the
 * last two in the order they were stored. Every sent session is read back on a later run and takes its seq place, so two
 * devices with the same sessions end in the same order and pick the same next letter.
 */
export const historyOrder = (sessions: readonly LoggedSession[], seqs: ReadonlyMap<string, number>, synced: ReadonlySet<string>): LoggedSession[] =>
  sessions
    .map((session, i) => {
      const key = sessionKey(session);
      const seq = seqs.get(key);
      return { session, i, seq: seq ?? 0, rank: seq !== undefined ? 0 : synced.has(key) ? 1 : 2 };
    })
    .sort((a, b) => (a.session.date < b.session.date ? -1 : a.session.date > b.session.date ? 1 : a.rank - b.rank || a.seq - b.seq || a.i - b.i))
    .map(({ session }) => session);

/**
 * A spreadsheet session as the store keeps it: the session the server sent, marked. sessionKey ignores the mark, so its key
 * stays the one the server knows. An export carries the mark, and the app's import keeps it (withSheetMarks); the server
 * drops it.
 */
export type SheetSession = LoggedSession & { readonly fromSheet: true };

export const markSheet = (session: LoggedSession): SheetSession => ({ ...session, fromSheet: true });

export const isFromSheet = (session: LoggedSession): boolean => "fromSheet" in session && session.fromSheet === true;

/**
 * History as the engine reads it: each spreadsheet session (isFromSheet) without the lifts any other session logs. A
 * spreadsheet set has no RIR and may be a typo, so it may seed a lift's first weight but never set the weight of a lift with
 * app history, whatever the dates or the order the sessions arrived in. A spreadsheet session keeps its date and letter even
 * when no lift is left, so the rotation and the modes do not move. Pure, and only a view: the store keeps every session as
 * the server sent it, with the key the server knows, so nothing here is ever sent or exported changed.
 */
export const forEngine = (history: readonly LoggedSession[]): readonly LoggedSession[] => {
  if (!history.some(isFromSheet)) return history;
  const appLifts = new Set(history.filter((s) => !isFromSheet(s)).flatMap((s) => s.exercises.map((e) => e.exerciseId)));
  return history.map((s) =>
    isFromSheet(s) && s.exercises.some((e) => appLifts.has(e.exerciseId))
      ? { date: s.date, letter: s.letter, tags: s.tags, exercises: s.exercises.filter((e) => !appLifts.has(e.exerciseId)) }
      : s,
  );
};

/**
 * `sessions`, as parseBackup read them from `text`, with the spreadsheet mark (markSheet) each one carries in the file. parseBackup
 * keeps the file's order and drops fields it does not know, so the mark is read here by position. A mark only ever hides a lift
 * from the engine where another session logs it, so a hand-made one cannot raise a target.
 */
export const withSheetMarks = (text: string, sessions: readonly LoggedSession[]): readonly LoggedSession[] => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return sessions;
  }
  const marks = isRecord(raw) && Array.isArray(raw.sessions) ? raw.sessions.map((s: unknown) => isRecord(s) && s.fromSheet === true) : [];
  return sessions.map((s, i) => (marks[i] === true ? markSheet(s) : s));
};

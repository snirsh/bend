import { calendarDate, daysBetween } from "../engine/dates.ts";
import { exerciseId, type CalendarDate, type ExerciseId, type LoggedSession, type SessionLetter } from "../engine/types.ts";
import { parseBackup, sessionKey } from "./backup.ts";
import { dateOrNull, isRecord } from "./reads.ts";
import type { Store } from "./storage.ts";

/**
 * A session dated after today, by at most this many days, comes from a device ahead of this one (the server takes dates up
 * to today in UTC+14). The cursor waits before it, so a later run reads it once it is not in the future.
 */
const AHEAD_DAYS = 2;

const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/** parseBackup refuses a session after its `today`; the date rules are applied by pullHistory instead. */
const ANY_DAY = calendarDate("9999-12-31");

/**
 * The session a client key holds (GET /api/sessions sends each app session as its sessionKey), checked with the backup's own
 * rules (parseBackup), or null. The key must be exactly the sessionKey of the session it holds, so the session stored here
 * merges with the copy on the device that sent it, and anything else, such as a row written by hand, is left out whole.
 */
export const fromKey = (key: string): LoggedSession | null => {
  // Never throws: a row written by hand, such as one nested too deep to stringify, is left out like any other bad key.
  try {
    return decode(key);
  } catch {
    return null;
  }
};

const decode = (key: string): LoggedSession | null => {
  const raw: unknown = JSON.parse(key);
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const [date, letter, exercises, tags]: readonly unknown[] = raw;
  if (!Array.isArray(exercises)) return null;
  const session = {
    date,
    letter,
    tags,
    exercises: exercises.map((e) =>
      Array.isArray(e) && Array.isArray(e[1])
        ? { exerciseId: e[0], sets: e[1].map((set: unknown) => (Array.isArray(set) ? { weight: set[0], reps: set[1], rir: set[2] } : null)) }
        : null,
    ),
  };
  const parsed = parseBackup(JSON.stringify({ app: "bend", schemaVersion: 1, exportedAt: "", sessions: [session] }), ANY_DAY);
  const [read] = parsed.ok ? parsed.backup.sessions : [];
  return read && sessionKey(read) === key ? read : null;
};

/**
 * A spreadsheet session as GET /api/sessions sends it: history to look at, never engine input. It is stored apart from the
 * app's sessions (Store.loadSheets), so the rotation, prescriptions and sync never see it. A weight is the kilograms the sheet
 * holds, sent as numeric text and read here exactly.
 */
export type SheetSession = {
  readonly seq: number;
  readonly date: CalendarDate;
  readonly letter: SessionLetter | null;
  readonly exercises: readonly {
    readonly exerciseId: ExerciseId | null;
    readonly name: string;
    readonly sets: readonly { readonly weight: number; readonly reps: number }[];
  }[];
};

const WEIGHT = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const isLetter = (v: unknown): v is SessionLetter => v === "A" || v === "B" || v === "C";
const isName = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The `sheet` of a spreadsheet row, or null when any part of it is not what server/history.ts sends. */
export const readSheet = (seq: number, raw: unknown): SheetSession | null => {
  if (!isRecord(raw) || !Array.isArray(raw.exercises)) return null;
  const date = dateOrNull(raw.date);
  const letter = raw.letter === null ? null : isLetter(raw.letter) ? raw.letter : undefined;
  if (!date || letter === undefined) return null;
  const exercises: SheetSession["exercises"][number][] = [];
  for (const e of raw.exercises) {
    if (!isRecord(e) || !isName(e.name) || (e.exerciseId !== null && !isName(e.exerciseId)) || !Array.isArray(e.sets) || e.sets.length === 0) return null;
    const sets: SheetSession["exercises"][number]["sets"][number][] = [];
    for (const set of e.sets) {
      const [text, reps]: readonly unknown[] = Array.isArray(set) && set.length === 2 ? set : [];
      const weight = typeof text === "string" && WEIGHT.test(text) ? Number(text) : 0;
      if (!(weight > 0 && Number.isFinite(weight) && isWhole(reps) && reps >= 0)) return null;
      sets.push({ weight, reps });
    }
    exercises.push({ exerciseId: e.exerciseId === null ? null : exerciseId(e.exerciseId), name: e.name, sets });
  }
  return { seq, date, letter, exercises };
};

/**
 * A row of GET /api/sessions: its seq, the session's client key as text, or null for a spreadsheet row, whether it is a
 * spreadsheet row, and the spreadsheet session it carries, or null when it carries none that reads.
 */
type Row = { readonly seq: number; readonly key: string | null; readonly spreadsheet: boolean; readonly sheet: SheetSession | null };
type Page = { readonly rows: readonly Row[]; readonly next: number | null };

/** A reply whose seqs are not all above `after` and increasing, or whose `next` is not its last seq, is not read at all. */
const readPage = (body: unknown, after: number): Page | null => {
  if (!isRecord(body) || !Array.isArray(body.sessions)) return null;
  const rows: Row[] = [];
  for (const raw of body.sessions) {
    const seq = isRecord(raw) ? raw.seq : undefined;
    if (!isWhole(seq) || seq <= (rows.at(-1)?.seq ?? after)) return null;
    const spreadsheet = isRecord(raw) && raw.source === "import_xlsx";
    // The server sends the key as JSON, so it is written back to the text it was stored as.
    const key = isRecord(raw) && !spreadsheet && raw.key !== null && raw.key !== undefined ? JSON.stringify(raw.key) : null;
    rows.push({ seq, key, spreadsheet, sheet: spreadsheet && isRecord(raw) ? readSheet(seq, raw.sheet) : null });
  }
  const last = rows.at(-1)?.seq;
  if (body.next === null) return { rows, next: null };
  return last !== undefined && body.next === last ? { rows, next: last } : null;
};

/** A session read from the server, with its seq there. */
type Fetched = { readonly session: LoggedSession; readonly seq: number };

/**
 * What one page leaves stored: its app sessions, its spreadsheet sessions, the seq of every row it read, decoded or not, and
 * the new cursor.
 */
export type FetchedPage = {
  readonly fetched: readonly Fetched[];
  readonly sheets: readonly SheetSession[];
  readonly read: readonly number[];
  readonly cursor: number;
  /** The spreadsheet cursor: `cursor`, or before a spreadsheet row whose sheet did not read, so a later run reads it again. */
  readonly sheetCursor: number;
};

/**
 * At 50 sessions a page, 2,500 sessions a run. A run may also spend up to REREAD pages inside the re-read window, so each run
 * reads at least MAX_PAGES pages past the cursor and the next run goes on from further along.
 */
const MAX_PAGES = 50;

/**
 * Each read starts this many seqs before the cursor. Seqs are given out at insert but can commit out of order, so a session
 * can become visible after one with a higher seq was read. One POST /api/sessions statement takes up to 25 seqs, so this
 * covers two syncs from different devices committing out of order. Rows this device already read are skipped, so they are
 * never decoded again.
 */
export const REREAD = 50;

export type HistoryStore = Pick<Store, "loadHistory" | "loadHistoryCursor" | "loadReadSeqs" | "loadSheets" | "loadSheetCursor" | "addFetched">;

/** One GET /api/sessions request: the status and, for a 200, the body. */
export type PageAnswer = { readonly status: number; readonly body: unknown };

/**
 * How a read ended. Only a complete read lets the run send: a session the server has is then stored and marked synced on
 * this device, so no copy of it is sent back. A partial read `failed` when a request failed after a stored page, rather than
 * stopping to wait for a session dated ahead or at the page cap.
 */
export type Pull =
  | { readonly kind: "complete"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "partial"; readonly history: readonly LoggedSession[]; readonly failed: boolean }
  | { readonly kind: "failed" }
  | { readonly kind: "signed-out" };

/**
 * Reads the sessions the server has after this device's cursor, less REREAD, page by page, and stores each page with its
 * cursor in one transaction (Store.addFetched), so a crash between pages leaves the cursor at the last stored page, and the
 * next run goes on from there. Each app row is decoded from its key (fromKey), and a key that does not decode is read past.
 * A spreadsheet row is stored with the spreadsheet sessions, apart from the app's. A session dated after today is left out;
 * one at most AHEAD_DAYS ahead makes the cursor wait before it. The read is complete at the last page. A wait, a failure
 * after a stored page, or the page cap leaves it partial, and a failure before any page is failed. `fetchPage` rejects or
 * resolves null when there is no answer.
 *
 * The spreadsheet sessions have a cursor of their own. A device that read the spreadsheet rows before they were stored, and
 * so has none, reads from the start once more: the app rows it read before are skipped, so none is decoded or added twice.
 * A spreadsheet row whose sheet does not read is not recorded as read, and the spreadsheet cursor waits before it, so each
 * later run reads it again until it does.
 */
export const pullHistory = async (store: HistoryStore, fetchPage: (after: number) => Promise<PageAnswer | null>, today: CalendarDate): Promise<Pull> => {
  const known = await store.loadReadSeqs();
  const sheetsKnown = new Set((await store.loadSheets()).map(({ seq }) => seq));
  let after = Math.max(0, Math.min(await store.loadHistoryCursor(), await store.loadSheetCursor()) - REREAD);
  let read = false;
  let unread: number | undefined;
  const stopped = async (failed: boolean): Promise<Pull> => (read ? { kind: "partial", history: await store.loadHistory(), failed } : { kind: "failed" });
  for (let pages = 0; pages < MAX_PAGES + REREAD; pages++) {
    const answer = await fetchPage(after).catch(() => null);
    if (answer?.status === 401) return { kind: "signed-out" };
    const page = answer?.status === 200 ? readPage(answer.body, after) : null;
    if (!page) return stopped(true);
    read = true;
    // A row read before is not decoded or dated again, so a later change to the rules or the clock cannot add it twice.
    const fresh = page.rows
      .filter(({ seq, spreadsheet }) => !(spreadsheet ? sheetsKnown : known).has(seq))
      .map((row) => ({ ...row, session: row.key === null ? null : fromKey(row.key) }));
    const daysAhead = (session: LoggedSession | null) => (session ? daysBetween(today, session.date) : 0);
    const ahead = (session: LoggedSession | null) => daysAhead(session) > 0;
    const waiting = fresh.find(({ session }) => ahead(session) && daysAhead(session) <= AHEAD_DAYS)?.seq;
    const before = ({ seq }: Row) => waiting === undefined || seq < waiting;
    const ready = fresh.filter(before);
    const cursor = page.rows.filter(before).at(-1)?.seq;
    unread ??= ready.find(({ spreadsheet, sheet }) => spreadsheet && !sheet)?.seq;
    if (cursor !== undefined) {
      await store.addFetched({
        fetched: ready.flatMap(({ session, seq }): Fetched[] => (session && !ahead(session) ? [{ session, seq }] : [])),
        sheets: ready.flatMap(({ sheet }) => (sheet ? [sheet] : [])),
        // A session dated after today is not stored or recorded as read yet: a later read inside the window can still find it.
        read: ready.filter(({ session, spreadsheet, sheet }) => !ahead(session) && (!spreadsheet || sheet)).map(({ seq }) => seq),
        cursor,
        sheetCursor: unread === undefined ? cursor : Math.min(cursor, unread - 1),
      });
    }
    // The sessions after one that waits are not read yet, so the read is not complete.
    if (waiting !== undefined) return stopped(false);
    if (page.next === null) return { kind: "complete", history: await store.loadHistory() };
    after = page.next;
  }
  return stopped(false);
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

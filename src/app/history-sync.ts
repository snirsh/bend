import { calendarDate, daysBetween } from "../engine/dates.ts";
import type { CalendarDate, LoggedSession } from "../engine/types.ts";
import { parseBackup, sessionKey } from "./backup.ts";
import { isRecord } from "./reads.ts";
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

/** A row of GET /api/sessions: its seq and the session's client key as text, or null for a spreadsheet row, which the app reads past. */
type Row = { readonly seq: number; readonly key: string | null };
type Page = { readonly rows: readonly Row[]; readonly next: number | null };

/** A reply whose seqs are not all above `after` and increasing, or whose `next` is not its last seq, is not read at all. */
const readPage = (body: unknown, after: number): Page | null => {
  if (!isRecord(body) || !Array.isArray(body.sessions)) return null;
  const rows: Row[] = [];
  for (const raw of body.sessions) {
    const seq = isRecord(raw) ? raw.seq : undefined;
    if (!isWhole(seq) || seq <= (rows.at(-1)?.seq ?? after)) return null;
    // A spreadsheet row has no key: its weights reach the app only through GET /api/sessions/spreadsheet (sheetSeed). The
    // server sends the key as JSON, so it is written back to the text it was stored as.
    const key = isRecord(raw) && raw.source !== "import_xlsx" && raw.key !== null && raw.key !== undefined ? JSON.stringify(raw.key) : null;
    rows.push({ seq, key });
  }
  const last = rows.at(-1)?.seq;
  if (body.next === null) return { rows, next: null };
  return last !== undefined && body.next === last ? { rows, next: last } : null;
};

/** A session read from the server, with its seq there. */
type Fetched = { readonly session: LoggedSession; readonly seq: number };

/**
 * What one page leaves stored: its sessions, the seq of every row it is done with (stored, or a row with no key, which is
 * read past), the seq of each row whose key did not decode, to read again on later runs, and the new cursor.
 */
export type FetchedPage = { readonly fetched: readonly Fetched[]; readonly read: readonly number[]; readonly retry: readonly number[]; readonly cursor: number };

/** Pages a run reads at most for rows to read again, before and apart from its read from the cursor. */
const RETRY_PAGES = 3;

/**
 * At 50 sessions a page, 2,500 sessions a run. A run may also spend up to REREAD pages inside the re-read window, so each run
 * reads at least MAX_PAGES pages past the cursor and the next run goes on from further along.
 */
const MAX_PAGES = 50;

/**
 * Each read starts this many seqs before the cursor. Seqs are given out at insert but can commit out of order, so a session
 * can become visible after one with a higher seq was read. One POST /api/sessions statement takes up to 25 seqs, so this
 * covers two syncs from different devices committing out of order. Rows this device is done with are skipped, so they are
 * never decoded again.
 */
export const REREAD = 50;

export type HistoryStore = Pick<Store, "loadHistory" | "loadHistoryCursor" | "loadReadSeqs" | "loadRetrySeqs" | "addFetched">;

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
 * next run goes on from there. Each app row is decoded from its key (fromKey); a spreadsheet row is read past. A key that
 * does not decode is read past too, and kept to read again: each later run first reads those rows again, up to
 * RETRY_PAGES pages, until they decode. A session dated after today is left out; one at most AHEAD_DAYS ahead makes the
 * cursor wait before it. The read is complete at the last page. A wait, a failure after a stored page, or the page cap leaves it partial, and
 * a failure before any page is failed. `fetchPage` rejects or resolves null when
 * there is no answer.
 */
export const pullHistory = async (store: HistoryStore, fetchPage: (after: number) => Promise<PageAnswer | null>, today: CalendarDate): Promise<Pull> => {
  const known = new Set(await store.loadReadSeqs());
  const retry = await store.loadRetrySeqs();
  let after = Math.max(0, (await store.loadHistoryCursor()) - REREAD);
  let read = false;
  const stopped = async (failed: boolean): Promise<Pull> => (read ? { kind: "partial", history: await store.loadHistory(), failed } : { kind: "failed" });
  const daysAhead = (session: LoggedSession | null) => (session ? daysBetween(today, session.date) : 0);
  const ahead = (session: LoggedSession | null) => daysAhead(session) > 0;
  /**
   * Stores what a page read after `from` holds and returns the seq of a session that waits, if any. Only the read from the
   * cursor (`main`) moves the cursor and waits; a page read for rows to read again stores what it can and moves nothing.
   */
  const take = async (page: Page, from: number, main: boolean) => {
    // A row read before is not decoded or dated again, so a later change to the rules or the clock cannot add it twice. A
    // row to read again is, even when an older app in another tab recorded it as read.
    const fresh = page.rows.filter(({ seq }) => !known.has(seq) || retry.has(seq)).map((row) => ({ ...row, session: row.key === null ? null : fromKey(row.key) }));
    const waiting = main ? fresh.find(({ session }) => ahead(session) && daysAhead(session) <= AHEAD_DAYS)?.seq : undefined;
    const before = ({ seq }: Row) => waiting === undefined || seq < waiting;
    const ready = fresh.filter(before);
    const last = page.rows.filter(before).at(-1)?.seq ?? (main ? undefined : from + 1);
    if (last === undefined) return waiting;
    // A session dated after today is not stored or recorded as read yet: a later read inside the window can still find it.
    // A seq to read again that the server no longer has is done with.
    const done = [
      ...[...retry].filter((seq) => seq > from && seq <= last && !page.rows.some((row) => row.seq === seq)),
      ...ready.filter(({ key, session }) => key === null || (session !== null && !ahead(session))).map(({ seq }) => seq),
    ];
    await store.addFetched({
      fetched: ready.flatMap(({ session, seq }): Fetched[] => (session && !ahead(session) ? [{ session, seq }] : [])),
      read: done,
      retry: ready.filter(({ key, session }) => key !== null && session === null).map(({ seq }) => seq),
      cursor: main ? last : 0,
    });
    for (const seq of done) known.add(seq);
    return waiting;
  };

  // Rows whose key did not decode on an earlier run, read again first: at most RETRY_PAGES pages, each from the next such
  // row the run has not read yet. They never count against the read from the cursor, so one that never decodes costs at
  // most that and never holds the read or the sends after it.
  const tried = new Set<number>();
  let tries = 0;
  // In stored order: a row read again that still does not decode goes to the back (Store.addFetched), so the next run
  // starts with the others and every row to read again is reached within a few runs.
  for (const seq of retry) {
    if (tried.has(seq)) continue;
    if (tries++ === RETRY_PAGES) break;
    const answer = await fetchPage(seq - 1).catch(() => null);
    if (answer?.status === 401) return { kind: "signed-out" };
    const page = answer?.status === 200 ? readPage(answer.body, seq - 1) : null;
    // The next run tries again.
    if (!page) break;
    await take(page, seq - 1, false);
    for (const row of page.rows) tried.add(row.seq);
  }

  for (let pages = 0; pages < MAX_PAGES + REREAD; pages++) {
    const answer = await fetchPage(after).catch(() => null);
    if (answer?.status === 401) return { kind: "signed-out" };
    const page = answer?.status === 200 ? readPage(answer.body, after) : null;
    if (!page) return stopped(true);
    read = true;
    // The sessions after one that waits are not read yet, so the read is not complete.
    if ((await take(page, after, true)) !== undefined) return stopped(false);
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

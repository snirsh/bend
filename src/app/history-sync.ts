import { daysBetween } from "../engine/dates.ts";
import { exerciseId, type CalendarDate, type LoggedExercise, type LoggedSession, type LoggedSet, type SessionLetter, type SessionTag } from "../engine/types.ts";
import { setProblem } from "../engine/validate.ts";
import { sessionKey } from "./backup.ts";
import { dateOrNull, isRecord } from "./reads.ts";
import type { Store } from "./storage.ts";

const LETTERS: readonly SessionLetter[] = ["A", "B", "C"];
const TAGS: readonly SessionTag[] = ["rough-night"];

/**
 * A session dated after today, by at most this many days, comes from a device ahead of this one (the server takes dates up
 * to today in UTC+14). The cursor waits before it, so a later run reads it once it is not in the future.
 */
const AHEAD_DAYS = 2;

const isLetter = (v: unknown): v is SessionLetter => LETTERS.some((l) => l === v);
const isTag = (v: unknown): v is SessionTag => TAGS.some((t) => t === v);
const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/**
 * A spreadsheet row (source import_xlsx). Spreadsheet history is not used by the engine: the device never stores it, so it
 * cannot set a weight or move the rotation, and nothing of it can be sent back. Seeding lifts from the spreadsheet is a
 * possible follow-up.
 */
const isSheetRow = (raw: unknown): boolean => isRecord(raw) && raw.source === "import_xlsx";

/** A weight as GET /api/sessions sends it: numeric text, so it reads back exactly. A number is read as it is. */
const weightOf = (v: unknown): number | null => (typeof v === "string" && v !== "" ? Number(v) : typeof v === "number" ? v : null);

type Kept = { readonly order: number; readonly exerciseId: string; readonly set: LoggedSet };

/** A set as the app logged it, with its exercise and logged order, or null when it is not one. */
const keptSet = (raw: unknown): Kept | null => {
  if (!isRecord(raw) || raw.done !== true || raw.weightBasis !== null || !isWhole(raw.exerciseOrder)) return null;
  const { exerciseId: id, reps, rir } = raw;
  const weight = weightOf(raw.weight);
  if (typeof id !== "string" || id === "" || weight === null || typeof reps !== "number" || typeof rir !== "number") return null;
  const set = { weight, reps, rir };
  return setProblem(set) ? null : { order: raw.exerciseOrder, exerciseId: id, set };
};

/**
 * One session of GET /api/sessions (server/history.ts) as engine history, or null when it is left out:
 *
 * - A spreadsheet row is left out (isSheetRow).
 * - An app session (source app, sync or import) is read whole or not at all. Every set must be done, name an exercise id,
 *   carry a weight, reps and RIR within the engine's bounds (setProblem) and no weight basis, as every set the app logs does.
 *   Otherwise the whole session is left out, never a cut-down copy with another sessionKey: the device that logged it keeps
 *   its copy, and the server dedupes a resend of it.
 * - A session the server sent without its sets (tooLarge, past what one reply can carry) is left out whole.
 * - A session dated after today on this device is left out: the engine refuses history that ends after today.
 *
 * A session that passes maps back to the session that was sent, with the same sessionKey, and merges with the copy already
 * on the device. Exercise ids the plan does not hold are kept: the engine finds history by the plan's ids.
 */
export const fromServer = (raw: unknown, today: CalendarDate): LoggedSession | null => {
  if (!isRecord(raw) || isSheetRow(raw) || !isLetter(raw.letter) || !Array.isArray(raw.sets) || !Array.isArray(raw.tags)) return null;
  const date = dateOrNull(raw.date);
  if (!date || date > today || raw.sets.length === 0) return null;
  const groups: { readonly order: number; readonly exerciseId: string; readonly sets: LoggedSet[] }[] = [];
  for (const rawSet of raw.sets) {
    const set = keptSet(rawSet);
    if (!set) return null;
    const last = groups.at(-1);
    if (last && last.order === set.order && last.exerciseId === set.exerciseId) last.sets.push(set.set);
    else groups.push({ order: set.order, exerciseId: set.exerciseId, sets: [set.set] });
  }
  const exercises: LoggedExercise[] = groups.map((g) => ({ exerciseId: exerciseId(g.exerciseId), sets: g.sets }));
  return { date, letter: raw.letter, exercises, tags: raw.tags.filter(isTag) };
};

/** True for a session dated after today. */
const isAfter = (raw: unknown, today: CalendarDate): boolean => {
  const date = isRecord(raw) ? dateOrNull(raw.date) : undefined;
  return !!date && date > today;
};

/**
 * True for an app session dated after today by at most AHEAD_DAYS: the cursor waits before it. One dated further ahead,
 * which only a device clock more than a day behind can see, is left out and the cursor moves past it. It is not recorded as
 * read, so a later read inside the REREAD window can still find it once its day comes. Spreadsheet rows never wait.
 */
const isAhead = (raw: unknown, today: CalendarDate): boolean => {
  const date = isRecord(raw) && !isSheetRow(raw) ? dateOrNull(raw.date) : undefined;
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

/** A session read from the server, with its seq there. */
type Fetched = { readonly session: LoggedSession; readonly seq: number };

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
 * covers two syncs from different devices committing out of order. Rows this device already read are skipped, so they are
 * never mapped again.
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
 * Reads the sessions the server has after this device's cursor, less REREAD, page by page, and stores each page with its
 * cursor in one transaction (Store.addFetched), so a crash between pages leaves the cursor at the last stored page, and the
 * next run goes on from there. The read is complete
 * at the last page. A session a little ahead of today (isAhead), which the cursor waits before, a failure after a stored
 * page, or the page cap leaves it partial, and a failure before any page is failed. `fetchPage` rejects or resolves null when
 * there is no answer.
 */
export const pullHistory = async (store: HistoryStore, fetchPage: (after: number) => Promise<PageAnswer | null>, today: CalendarDate): Promise<Pull> => {
  const known = await store.loadReadSeqs();
  let after = Math.max(0, (await store.loadHistoryCursor()) - REREAD);
  let read = false;
  const stopped = async (): Promise<Pull> => (read ? { kind: "partial", history: await store.loadHistory() } : { kind: "failed" });
  for (let pages = 0; pages < MAX_PAGES + REREAD; pages++) {
    const answer = await fetchPage(after).catch(() => null);
    if (answer?.status === 401) return { kind: "signed-out" };
    const page = answer?.status === 200 ? readPage(answer.body, after) : null;
    if (!page) return stopped();
    read = true;
    // A row stored before is not mapped or dated again, so a later change to the rules or the clock cannot add it twice.
    const fresh = page.rows.filter(({ seq }) => !known.has(seq));
    const waiting = fresh.find(({ raw }) => isAhead(raw, today))?.seq;
    const before = ({ seq }: Row) => waiting === undefined || seq < waiting;
    const ready = fresh.filter(before);
    const cursor = page.rows.filter(before).at(-1)?.seq;
    if (cursor !== undefined) {
      await store.addFetched({
        fetched: ready.flatMap(({ raw, seq }): Fetched[] => {
          const session = fromServer(raw, today);
          return session ? [{ session, seq }] : [];
        }),
        // An app row dated after today maps to nothing yet, so it is not recorded as read: a later read can still find it.
        read: ready.filter(({ raw }) => isSheetRow(raw) || !isAfter(raw, today)).map(({ seq }) => seq),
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

import type { CalendarDate, ExerciseId, LoggedSet } from "../engine/types.ts";
import { byDate, plusDays, weekday, weekStart } from "../plan/week.ts";
import { dateOrNull, isRecord, land, shownFor, type Landed } from "./reads.ts";
import type { Auth } from "./server.ts";

/** A session's heaviest set of one lift. */
export type TopSet = { readonly date: CalendarDate; readonly weight: number; readonly reps: number };

export type LiftTrend = {
  readonly exerciseId: ExerciseId;
  /** One per session that logged the lift, oldest first. Same-date sessions keep their stored order. */
  readonly points: readonly TopSet[];
  readonly latest: TopSet;
  /** null after a single session. */
  readonly previous: TopSet | null;
  /** The heaviest weight, then the most reps. A tie keeps the earliest: when it was first reached. */
  readonly best: TopSet;
};

const heavier = (a: Pick<TopSet, "weight" | "reps">, b: Pick<TopSet, "weight" | "reps">): boolean => a.weight > b.weight || (a.weight === b.weight && a.reps > b.reps);

type Lifted = Pick<LoggedSet, "weight" | "reps">;

/** A session as the lift trends read it: an app session, or a spreadsheet session (sessions.ts sheetLifts). */
export type LiftSession = { readonly date: CalendarDate; readonly exercises: readonly { readonly exerciseId: ExerciseId; readonly sets: readonly Lifted[] }[] };

/** The heaviest set, then the most reps, then the first logged. A set of 0 reps lifted nothing, so it never counts. */
const topSet = (date: CalendarDate, sets: readonly Lifted[]): TopSet | null =>
  sets.reduce<TopSet | null>((top, s) => (s.reps > 0 && (top === null || heavier(s, top)) ? { date, weight: s.weight, reps: s.reps } : top), null);

/** Each lift's top set per session. The most recently logged lift comes first, and lifts logged in the same session by id. */
export const liftTrends = (history: readonly LiftSession[]): readonly LiftTrend[] => {
  const lifts = new Map<ExerciseId, { last: number; points: TopSet[] }>();
  byDate(history).forEach((session, i) => {
    for (const id of new Set(session.exercises.map((e) => e.exerciseId))) {
      const top = topSet(
        session.date,
        session.exercises.filter((e) => e.exerciseId === id).flatMap((e) => e.sets),
      );
      if (!top) continue;
      const lift = lifts.get(id) ?? { last: i, points: [] };
      lift.last = i;
      lift.points.push(top);
      lifts.set(id, lift);
    }
  });
  return [...lifts]
    .sort(([a, x], [b, y]) => y.last - x.last || (a < b ? -1 : a > b ? 1 : 0))
    .map(([exerciseId, { points }]) => ({
      exerciseId,
      points,
      latest: points.at(-1)!,
      previous: points.at(-2) ?? null,
      best: points.reduce((best, p) => (heavier(p, best) ? p : best)),
    }));
};

/** The latest top set against the one before it, or null after a single session. */
export const change = (trend: LiftTrend): { readonly weight: number; readonly reps: number } | null =>
  trend.previous && { weight: trend.latest.weight - trend.previous.weight, reps: trend.latest.reps - trend.previous.reps };

export type WeekCount = { readonly start: CalendarDate; readonly count: number; readonly current: boolean };

/** Sessions per week, Sunday to Saturday, for the `weeks` weeks ending with the week of `today`, oldest first. Sessions after `today` are ignored. */
export const weekCounts = (history: readonly { readonly date: CalendarDate }[], today: CalendarDate, weeks = 8): readonly WeekCount[] => {
  const first = plusDays(weekStart(today), -7 * (weeks - 1));
  const counts = new Map<CalendarDate, number>();
  for (const { date } of history) {
    if (date < first || date > today) continue;
    counts.set(weekStart(date), (counts.get(weekStart(date)) ?? 0) + 1);
  }
  return Array.from({ length: weeks }, (_, i) => {
    const start = plusDays(first, 7 * i);
    return { start, count: counts.get(start) ?? 0, current: i === weeks - 1 };
  });
};

/** A plan revision as GET /api/progress lists it, without its plan. */
export type Revision = {
  readonly id: string;
  readonly author: "app" | "trainer" | "snir";
  readonly status: "proposed" | "active";
  readonly reason: string;
  readonly effectiveWeek: CalendarDate | null;
  /** ISO timestamp. */
  readonly createdAt: string;
  /** The current plan, as the server marks it: the latest active revision. */
  readonly current: boolean;
  /** The revision this one was accepted from, or null. */
  readonly basedOn: string | null;
};

export type WeekNote = {
  readonly id: string;
  readonly author: "trainer" | "snir";
  /** The Sunday of the week the note is about. */
  readonly weekStart: CalendarDate;
  /** Plain text, line breaks kept. */
  readonly body: string;
  /** ISO timestamp. */
  readonly createdAt: string;
};

export type Checkin = { readonly date: CalendarDate; readonly sleepHours: number | null; readonly bodyweightKg: number | null };

/** GET /api/progress, newest first in each list. */
export type Progress = { readonly revisions: readonly Revision[]; readonly weekNotes: readonly WeekNote[]; readonly checkins: readonly Checkin[] };

const EMPTY: Progress = { revisions: [], weekNotes: [], checkins: [] };

const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): v is T =>
    values.some((x) => x === v);
const isRevisionAuthor = oneOf<Revision["author"]>(["app", "trainer", "snir"]);
const isStatus = oneOf<Revision["status"]>(["proposed", "active"]);
const isNoteAuthor = oneOf<WeekNote["author"]>(["trainer", "snir"]);

const isId = (v: unknown): v is string => typeof v === "string" && v !== "";
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
/** A UTC time as the server writes it (server/trainer.ts `iso`), on a real date, with or without milliseconds. */
const isTime = (v: unknown): v is string => {
  const match = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{3})?Z$/.exec(v) : null;
  return match !== null && dateOrNull(match[1]) !== undefined;
};
/** `undefined` when the value is neither null nor a finite number that passes `ok`. */
const amount = (v: unknown, ok: (n: number) => boolean): number | null | undefined => {
  if (v === null) return null;
  return typeof v === "number" && Number.isFinite(v) && ok(v) ? v : undefined;
};

const parseRevision = (raw: unknown): Revision | null => {
  if (!isRecord(raw)) return null;
  const { id, author, status, reason, createdAt, current } = raw;
  const effectiveWeek = dateOrNull(raw.effectiveWeek);
  if (!isId(id) || !isRevisionAuthor(author) || !isStatus(status) || !isText(reason) || effectiveWeek === undefined || !isTime(createdAt)) return null;
  const basedOn = raw.basedOn === null || raw.basedOn === undefined ? null : isId(raw.basedOn) ? raw.basedOn : undefined;
  if (typeof current !== "boolean" || basedOn === undefined) return null;
  return { id, author, status, reason, effectiveWeek, createdAt, current, basedOn };
};

const parseWeekNote = (raw: unknown): WeekNote | null => {
  if (!isRecord(raw)) return null;
  const { id, author, body, createdAt } = raw;
  const week = dateOrNull(raw.weekStart);
  if (!isId(id) || !isNoteAuthor(author) || !week || weekday(week) !== 0 || !isText(body) || !isTime(createdAt)) return null;
  return { id, author, weekStart: week, body, createdAt };
};

const parseCheckin = (raw: unknown): Checkin | null => {
  if (!isRecord(raw)) return null;
  const date = dateOrNull(raw.date);
  const sleepHours = amount(raw.sleepHours, (h) => h >= 0 && h <= 24);
  const bodyweightKg = amount(raw.bodyweightKg, (kg) => kg > 0);
  if (!date || sleepHours === undefined || bodyweightKg === undefined) return null;
  return { date, sleepHours, bodyweightKg };
};

const rows = <T>(list: unknown, parse: (raw: unknown) => T | null): readonly T[] => (Array.isArray(list) ? list.flatMap((raw: unknown) => parse(raw) ?? []) : []);

/** A GET /api/progress body. Never throws: a malformed row is dropped, and a body that is not an object is empty. */
export const parseProgress = (body: unknown): Progress => {
  if (!isRecord(body)) return EMPTY;
  return { revisions: rows(body.revisions, parseRevision), weekNotes: rows(body.weekNotes, parseWeekNote), checkins: rows(body.checkins, parseCheckin) };
};

export type ReviewEntry =
  | { readonly kind: "week-note"; readonly id: string; readonly at: string; readonly author: WeekNote["author"]; readonly weekStart: CalendarDate; readonly body: string }
  | {
      readonly kind: "revision";
      readonly id: string;
      readonly at: string;
      readonly author: Revision["author"];
      readonly status: Revision["status"];
      readonly reason: string;
      readonly effectiveWeek: CalendarDate | null;
      readonly current: boolean;
      readonly basedOn: string | null;
    };

/**
 * The week notes and plan revisions as one log, newest first. Rows in the same millisecond keep the server's order,
 * which sorts by microsecond then id, and a revision comes before a week note.
 */
export const reviewLog = (progress: Progress): readonly ReviewEntry[] =>
  [
    ...progress.revisions.map(({ createdAt, ...r }): ReviewEntry => ({ ...r, kind: "revision", at: createdAt })),
    ...progress.weekNotes.map(({ createdAt, ...n }): ReviewEntry => ({ ...n, kind: "week-note", at: createdAt })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

const sameText = (a: string, b: string) => a.trim() === b.trim();

/**
 * What the review lists under the current plan, newest first. A revision whose reason is the current plan's is a line
 * without its text (`repeat`), as the text shows once above it. The current plan and the proposal it was accepted from
 * (basedOn), when that has the same reason, are one line ("accepted"). Every other entry shows as reviewLog has it.
 */
export type ReviewItem =
  | { readonly kind: "entry"; readonly entry: ReviewEntry; readonly repeat: boolean }
  | { readonly kind: "accepted"; readonly active: Extract<ReviewEntry, { kind: "revision" }>; readonly proposal: Extract<ReviewEntry, { kind: "revision" }> };

export const reviewItems = (log: readonly ReviewEntry[]): { readonly current: string | null; readonly items: readonly ReviewItem[] } => {
  const current = log.find((e) => e.kind === "revision" && e.current);
  if (current?.kind !== "revision") return { current: null, items: log.map((entry) => ({ kind: "entry", entry, repeat: false })) };
  const proposal = log.find(
    (e): e is Extract<ReviewEntry, { kind: "revision" }> =>
      e.kind === "revision" && e.id === current.basedOn && e.status === "proposed" && sameText(e.reason, current.reason),
  );
  const items = log.flatMap((entry): ReviewItem[] => {
    if (entry === proposal) return [];
    if (entry === current && proposal) return [{ kind: "accepted", active: current, proposal }];
    return [{ kind: "entry", entry, repeat: entry.kind === "revision" && sameText(entry.reason, current.reason) }];
  });
  return { current: current.reason, items };
};

/** One check-in value per date, oldest first. A date's first row wins, the newest in server order, and a missing value is skipped. */
export const series = (checkins: readonly Checkin[], key: "sleepHours" | "bodyweightKg"): readonly { readonly date: CalendarDate; readonly value: number }[] => {
  const byDay = new Map<CalendarDate, number>();
  for (const c of checkins) {
    const value = c[key];
    if (value !== null && !byDay.has(c.date)) byDay.set(c.date, value);
  }
  return [...byDay].map(([date, value]) => ({ date, value })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
};

/** What Progress shows of GET /api/progress under the current sign-in. */
export type ProgressView =
  | { readonly kind: "off" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "loaded"; readonly progress: Progress };

/**
 * The answer that landed, and the reads since Progress opened under the sign-in they ran under: how many are still out,
 * and whether one failed or could not run.
 */
export type ProgressReads = {
  readonly landed: Landed<Progress> | null;
  readonly tries: { readonly auth: Auth; readonly out: number; readonly missed: boolean } | null;
};

/** A read starts, cannot run because the device is offline, or answers (null when it failed); or Progress closes. */
export type ProgressRead =
  | { readonly kind: "start"; readonly auth: Auth }
  | { readonly kind: "offline"; readonly auth: Auth }
  | { readonly kind: "answer"; readonly auth: Auth; readonly read: number; readonly body: unknown }
  | { readonly kind: "close" };

export const NO_READS: ProgressReads = { landed: null, tries: null };

/** `land` decides which answer shows. Closing forgets the reads still out, whose answers are dropped, and keeps what landed. */
export const stepReads = (state: ProgressReads, event: ProgressRead): ProgressReads => {
  if (event.kind === "close") return { landed: state.landed, tries: null };
  const tries = state.tries?.auth === event.auth ? state.tries : { auth: event.auth, out: 0, missed: false };
  switch (event.kind) {
    case "start":
      return { ...state, tries: { ...tries, out: tries.out + 1 } };
    case "offline":
      return { ...state, tries: { ...tries, missed: true } };
    case "answer":
      return {
        landed: land(state.landed, event.auth, event.read, event.body, parseProgress),
        tries: { ...tries, out: Math.max(0, tries.out - 1), missed: tries.missed || event.body === null },
      };
  }
};

/**
 * An answer that landed under `auth` shows, through later reads and failures. Without one, Progress is loading while a
 * read is out or before the first starts, and failed once every read since it opened failed or could not run.
 */
export const progressView = (state: ProgressReads, auth: Auth): ProgressView => {
  if (auth.kind !== "signed-in") return { kind: "off" };
  const progress = shownFor(state.landed, auth);
  if (progress) return { kind: "loaded", progress };
  const tries = state.tries?.auth === auth ? state.tries : null;
  return tries && tries.out === 0 && tries.missed ? { kind: "failed" } : { kind: "loading" };
};

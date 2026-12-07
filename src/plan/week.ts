import type { CalendarDate, LoggedSession, SessionLetter } from "../engine/types.ts";

/** 0 = Sunday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
/** Friday (5) and Saturday (6) are always rest. */
export type TrainingDay = 0 | 1 | 2 | 3 | 4;

type Count = 1 | 2 | 3 | 4 | 5;

/**
 * Plain data. `trainingDays` and `slotsPerWeek` mirror plan_revisions.training_days and slots_per_week, and
 * `minSessionsPerWeek` lives in plan_revisions.plan. The week always starts on Sunday. A minimum above
 * `slotsPerWeek` counts as `slotsPerWeek`.
 */
export type WeekSettings = { readonly trainingDays: readonly [TrainingDay, ...TrainingDay[]]; readonly slotsPerWeek: Count; readonly minSessionsPerWeek: Count };

export const DEFAULT_WEEK: WeekSettings = { trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 3, minSessionsPerWeek: 2 };

type PendingStatus = "next" | "open" | "optional" | "missed";

export type Slot =
  | { readonly status: "done"; readonly letter: SessionLetter; readonly date: CalendarDate }
  | { readonly status: PendingStatus; readonly letter: SessionLetter };

const DAY_MS = 86_400_000;
// The engine's rotation (src/engine/prescribe.ts keeps its copy private).
const NEXT_LETTER: Readonly<Record<SessionLetter, SessionLetter>> = { A: "B", B: "C", C: "A" };

const utcMs = (date: CalendarDate): number => Date.parse(`${date}T00:00:00Z`);
export const plusDays = (date: CalendarDate, days: number): CalendarDate => new Date(utcMs(date) + days * DAY_MS).toISOString().slice(0, 10) as CalendarDate;

export const weekday = (date: CalendarDate): Weekday => new Date(utcMs(date)).getUTCDay() as Weekday;

/** The Sunday on or before `date`. */
export const weekStart = (date: CalendarDate): CalendarDate => plusDays(date, -weekday(date));

/** The Saturday on or after `date`. */
export const weekEnd = (date: CalendarDate): CalendarDate => plusDays(weekStart(date), 6);

/** The sessions that count as a full week: the minimum, capped at the slots. */
export const weekMinimum = (settings: WeekSettings): number => Math.min(settings.minSessionsPerWeek, settings.slotsPerWeek);

export const isTrainingDay = (settings: WeekSettings, date: CalendarDate): boolean => settings.trainingDays.some((d) => d === weekday(date));

/** Stable, so same-date sessions keep their input order, exactly as nextSession orders history. */
export const byDate = <T extends Pick<LoggedSession, "date">>(history: readonly T[]): T[] =>
  [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

const rotation = (after: SessionLetter | undefined, count: number): SessionLetter[] => {
  const letters: SessionLetter[] = [];
  for (let letter = after ? NEXT_LETTER[after] : "A"; letters.length < count; letter = NEXT_LETTER[letter]) letters.push(letter);
  return letters;
};

/**
 * This week's slots as of `today`: the done ones first, then the rest of the A/B/C rotation. Sessions after
 * `today` are ignored. Until the last training day has passed, the first pending slot is "next" on a training
 * day and "open" otherwise, and the rest are "open". Once it has passed, the slots up to the minimum that are
 * still pending are "missed" and the rest "optional", so a stretch slot is never missed.
 */
export const weekSlots = (history: readonly LoggedSession[], settings: WeekSettings, today: CalendarDate): readonly Slot[] => {
  const past = byDate(history.filter((s) => s.date <= today));
  const start = weekStart(today);
  const done: Slot[] = past
    .filter((s) => s.date >= start)
    .slice(0, settings.slotsPerWeek)
    .map(({ letter, date }) => ({ status: "done", letter, date }));
  const weekOver = weekday(today) > Math.max(...settings.trainingDays);
  const pending = rotation(past.at(-1)?.letter, settings.slotsPerWeek - done.length).map((letter, i): Slot => {
    if (weekOver) return { status: done.length + i < weekMinimum(settings) ? "missed" : "optional", letter };
    return { status: i === 0 && isTrainingDay(settings, today) ? "next" : "open", letter };
  });
  return [...done, ...pending];
};

/**
 * True when every training day left this week is needed to reach the minimum, and today's workout alone would
 * not reach it. Once the minimum is out of reach it stays quiet: there is nothing left to nudge toward. Today
 * counts as a day left only if it is a training day with nothing logged yet.
 */
export const weekNudge = (history: readonly LoggedSession[], settings: WeekSettings, today: CalendarDate): boolean => {
  const done = weekSlots(history, settings, today).filter((s) => s.status === "done").length;
  const needed = Math.max(0, weekMinimum(settings) - done);
  const now = weekday(today);
  const todayCounts = isTrainingDay(settings, today) && !history.some((s) => s.date === today);
  const daysLeft = new Set(settings.trainingDays.filter((d) => d > now)).size + (todayCounts ? 1 : 0);
  return daysLeft > 0 && needed === daysLeft && needed > (todayCounts ? 1 : 0);
};

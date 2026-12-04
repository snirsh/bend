import type { CalendarDate, LoggedSession, SessionLetter } from "../engine/types.ts";

/** 0 = Sunday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
/** Friday (5) and Saturday (6) are always rest. */
export type TrainingDay = 0 | 1 | 2 | 3 | 4;

/** Mirrors plan_revisions.training_days and slots_per_week; the week always starts on Sunday. */
export type WeekSettings = { readonly trainingDays: readonly TrainingDay[]; readonly slotsPerWeek: 1 | 2 | 3 | 4 | 5 };

export const DEFAULT_WEEK: WeekSettings = { trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 3 };

type PendingStatus = "next" | "open" | "missed";

export type Slot =
  | { readonly status: "done"; readonly letter: SessionLetter; readonly date: CalendarDate }
  | { readonly status: PendingStatus; readonly letter: SessionLetter };

const DAY_MS = 86_400_000;
// The engine's rotation (src/engine/prescribe.ts keeps its copy private).
const NEXT_LETTER: Readonly<Record<SessionLetter, SessionLetter>> = { A: "B", B: "C", C: "A" };

const utcMs = (date: CalendarDate): number => Date.parse(`${date}T00:00:00Z`);
const weekday = (date: CalendarDate): Weekday => new Date(utcMs(date)).getUTCDay() as Weekday;

/** The Sunday on or before `date`. */
export const weekStart = (date: CalendarDate): CalendarDate => new Date(utcMs(date) - weekday(date) * DAY_MS).toISOString().slice(0, 10) as CalendarDate;

// Stable sort, so same-date sessions keep their input order, exactly as nextSession orders history.
const byDate = (history: readonly LoggedSession[]): LoggedSession[] => [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

const pendingStatuses = (today: Weekday, trainingDays: readonly Weekday[]): { readonly first: PendingStatus; readonly rest: PendingStatus } => {
  if (today > Math.max(...trainingDays)) return { first: "missed", rest: "missed" };
  return { first: trainingDays.includes(today) ? "next" : "open", rest: "open" };
};

const rotation = (after: SessionLetter | undefined, count: number): SessionLetter[] => {
  const letters: SessionLetter[] = [];
  for (let letter = after ? NEXT_LETTER[after] : "A"; letters.length < count; letter = NEXT_LETTER[letter]) letters.push(letter);
  return letters;
};

/** This week's slots as of `today`: the done ones first, then the rest of the A/B/C rotation. Sessions after `today` are ignored. */
export const weekSlots = (history: readonly LoggedSession[], settings: WeekSettings, today: CalendarDate): readonly Slot[] => {
  const past = byDate(history.filter((s) => s.date <= today));
  const start = weekStart(today);
  const done: Slot[] = past
    .filter((s) => s.date >= start)
    .slice(0, settings.slotsPerWeek)
    .map(({ letter, date }) => ({ status: "done", letter, date }));
  const { first, rest } = pendingStatuses(weekday(today), settings.trainingDays);
  const pending = rotation(past.at(-1)?.letter, settings.slotsPerWeek - done.length).map((letter, i): Slot => ({ status: i === 0 ? first : rest, letter }));
  return [...done, ...pending];
};

/** True when fewer training days are left this week than open slots. Today counts only if it is a training day with no session logged yet. Missed slots (Fri/Sat) never nudge. */
export const weekNudge = (history: readonly LoggedSession[], settings: WeekSettings, today: CalendarDate): boolean => {
  const slots = weekSlots(history, settings, today);
  const open = slots.filter((s) => s.status === "next" || s.status === "open").length;
  const loggedToday = slots.some((s) => s.status === "done" && s.date === today);
  const now = weekday(today);
  const daysLeft = [...new Set(settings.trainingDays)].filter((d) => d > now || (d === now && !loggedToday)).length;
  return daysLeft < open;
};

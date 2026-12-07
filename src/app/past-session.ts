import { calendarDate } from "../engine/dates.ts";
import { nextSession } from "../engine/prescribe.ts";
import type { CalendarDate, ExerciseId, LoggedSession, LoggedSet, Plan, PrescribedExercise, SessionLetter } from "../engine/types.ts";
import { parseBackup, sessionKey } from "./backup.ts";
import { nextTargets } from "./preview.ts";
import type { SetValues } from "./ui/SetStage.tsx";

/** A move of a past session as the lifter enters it. It joins the draft with its first set and leaves with its last. */
export type DraftMove = { readonly exerciseId: ExerciseId; readonly sets: readonly [LoggedSet, ...LoggedSet[]] };

/** The add-past-session form before it is read into a session. `date` is the date field's text, "" when empty. */
export type Draft = { readonly date: string; readonly letter: SessionLetter; readonly roughNight: boolean; readonly moves: readonly DraftMove[] };

export type DraftErrors = { readonly date?: string | undefined; readonly sets?: string | undefined };

export type ReadDraft = { readonly ok: true; readonly session: LoggedSession } | { readonly ok: false; readonly errors: DraftErrors };

/** The set appended to its move, or a new move at the end when the draft has none of it yet. */
export const addSet = (moves: readonly DraftMove[], exerciseId: ExerciseId, set: LoggedSet): readonly DraftMove[] =>
  moves.some((m) => m.exerciseId === exerciseId)
    ? moves.map((m) => (m.exerciseId === exerciseId ? { exerciseId, sets: [...m.sets, set] } : m))
    : [...moves, { exerciseId, sets: [set] }];

/** The draft without set `index` of `exerciseId`, and without the move once its last set goes. */
export const removeSet = (moves: readonly DraftMove[], exerciseId: ExerciseId, index: number): readonly DraftMove[] =>
  moves.flatMap((m) => {
    if (m.exerciseId !== exerciseId) return [m];
    const [first, ...rest] = m.sets.filter((_, i) => i !== index);
    return first ? [{ exerciseId, sets: [first, ...rest] }] : [];
  });

export type ReadSet = { readonly ok: true; readonly set: LoggedSet } | { readonly ok: false; readonly error: string };

/**
 * The set the fields hold, or what to fix. The weight field keeps a typed weight as it is, so it is checked here; the reps
 * field holds a whole number from 0 to 100 and RIR is one of the fixed choices. readDraft holds every set to parseBackup.
 */
export const readSet = ({ weight, reps, rir }: SetValues): ReadSet => {
  if (weight === null || reps === null || rir === null)
    return { ok: false, error: `Pick ${weight === null ? "a weight" : reps === null ? "reps" : "RIR"} to add this set.` };
  if (!(Number.isFinite(weight) && weight > 0)) return { ok: false, error: "Weight must be more than 0 kg." };
  return { ok: true, set: { weight, reps, rir: Number(rir) } };
};

const dateError = (text: string, today: CalendarDate): string | null => {
  if (text === "") return "Pick the date of the session.";
  try {
    return calendarDate(text) > today ? "Pick today or an earlier date." : null;
  } catch {
    return "Pick a real date.";
  }
};

/**
 * The draft as the session Import backup would store: built as a one-session BackupV1 and read with parseBackup, so it
 * meets every rule an imported session does. Otherwise the field errors, in plain words.
 */
export const readDraft = ({ date, letter, roughNight, moves }: Draft, today: CalendarDate): ReadDraft => {
  const dated = dateError(date, today);
  if (dated !== null || moves.length === 0)
    return { ok: false, errors: { ...(dated === null ? {} : { date: dated }), ...(moves.length === 0 ? { sets: "Add at least one set." } : {}) } };
  const raw = { date, letter, exercises: moves, tags: roughNight ? ["rough-night"] : [] };
  const parsed = parseBackup(JSON.stringify({ app: "bend", schemaVersion: 1, exportedAt: "", sessions: [raw] }), today);
  const [session] = parsed.ok ? parsed.backup.sessions : [];
  return session ? { ok: true, session } : { ok: false, errors: { sets: parsed.ok ? "Add at least one set." : parsed.error } };
};

/** A move whose next target saving the session changes, as the engine prescribes it before and after. */
export type TargetChange = { readonly before: PrescribedExercise; readonly after: PrescribedExercise };

/**
 * What saving `session` does beyond adding it to history, for the confirm step to say only what applies: nothing when an
 * identical session is stored already; otherwise whether today turns done, the letter Start opens next when it changes, and
 * each move whose next target changes: the session's own moves on its day, and, while the next letter stays, every move of
 * the next session, which a backfill can move too (a gap it fills can end a deload).
 */
export type Effects =
  | { readonly kind: "duplicate" }
  | { readonly kind: "new"; readonly todayDone: boolean; readonly nextLetter: SessionLetter | null; readonly targets: readonly TargetChange[] };

const prescribed = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate) => {
  try {
    return nextSession(history, plan, today);
  } catch {
    return null;
  }
};

const changes = (before: readonly PrescribedExercise[], after: readonly PrescribedExercise[]): TargetChange[] =>
  after.flatMap((now) => {
    const was = before.find((b) => b.exerciseId === now.exerciseId);
    // Everything Target shows: a backfill can end a bridge, which takes away only a move's RPE.
    const shown = (e: PrescribedExercise) => [e.weight, e.targetReps, e.targetSets, e.targetRpe].join();
    return was && shown(was) !== shown(now) ? [{ before: was, after: now }] : [];
  });

/** Stored sessions keep the order they were added in, and the engine orders by date, so a new one goes last on its date. */
export const effectsOf = (history: readonly LoggedSession[], session: LoggedSession, plan: Plan, today: CalendarDate): Effects => {
  const key = sessionKey(session);
  if (history.some((s) => sessionKey(s) === key)) return { kind: "duplicate" };
  const after = [...history, session];
  const [was, next] = [prescribed(history, plan, today), prescribed(after, plan, today)];
  const targets = [
    ...changes(nextTargets(history, plan, session, today), nextTargets(after, plan, session, today)),
    ...(was && next && was.letter === next.letter ? changes(was.exercises, next.exercises) : []),
  ];
  return {
    kind: "new",
    todayDone: session.date === today && !history.some((s) => s.date === today),
    nextLetter: next?.letter === was?.letter ? null : (next?.letter ?? null),
    // A move on both lists is listed once.
    targets: [...new Map(targets.map((t) => [t.after.exerciseId, t])).values()],
  };
};

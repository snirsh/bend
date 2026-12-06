import type { ExerciseId, LoggedSession, LoggedSet, Plan, PrescribedExercise, Prescription, SessionTag } from "../engine/types.ts";
import { hitsTarget } from "../engine/progression.ts";
import { setProblem } from "../engine/validate.ts";
import { isRecord } from "./reads.ts";

export type SetSlot = {
  readonly exerciseId: ExerciseId;
  /** 0-based set number within the exercise. */
  readonly setIndex: number;
  /** 0-based position among the day's blocks that have a prescribed exercise. */
  readonly block: number;
};

/** A move the lifter took out of the workout before its first set: skipped, or swapped for the move `to`. */
export type Dropped =
  | { readonly kind: "skipped"; readonly exerciseId: ExerciseId }
  | { readonly kind: "swapped"; readonly exerciseId: ExerciseId; readonly to: ExerciseId };

/** The workout in progress. Saved after every change, so a reload resumes it. */
export type InProgress = {
  readonly version: 2;
  /** From `nextSession` when the workout starts. A move swapped in later joins it with its own prescription. */
  readonly prescription: Prescription;
  /**
   * The plan the workout started from, so it keeps its weight steps and names whatever plan the device stores later.
   * A workout saved before this was kept runs on the plan the app runs on.
   */
  readonly plan?: Plan;
  /** Superset blocks interleave by set (A1, B1, A2, B2), then straight sets follow. */
  readonly order: readonly SetSlot[];
  /**
   * Sets are logged in `order`: `logged[i]` is the set done for `order[i]`. Slots from `logged.length` on are still to do,
   * and only they change when the lifter skips, reorders, adds a set or swaps a move.
   */
  readonly logged: readonly LoggedSet[];
  readonly tags: readonly SessionTag[];
  readonly dropped: readonly Dropped[];
};

export type UpNext = {
  readonly slot: SetSlot;
  readonly exercise: PrescribedExercise;
  /** `null` means never logged: the lifter picks a starting weight. */
  readonly weight: number | null;
  readonly reps: number;
  /** The same set last time, or that session's final set when it had fewer sets. */
  readonly last: LoggedSet | null;
  /** How many sets the move has today, an added set included. */
  readonly planned: number;
};

const ROUGH_NIGHT: SessionTag = "rough-night";

/** The highest RIR the app logs, shown as "5+": progression only asks whether RIR is at most 2. Imports keep the engine's 0-10. */
export const MAX_LOGGED_RIR = 5;

export const startWorkout = (prescription: Prescription, plan: Plan): InProgress => {
  const blocks = plan.days[prescription.letter].blocks
    .map((b) =>
      (b.kind === "superset" ? b.exercises : [b.exercise]).flatMap((id) => prescription.exercises.filter((e) => e.exerciseId === id || e.substitutedFrom === id)),
    )
    .filter((exercises) => exercises.length > 0);
  const order = blocks.flatMap((exercises, block) =>
    Array.from({ length: Math.max(...exercises.map((e) => e.targetSets)) }, (_, setIndex) =>
      exercises.filter((e) => setIndex < e.targetSets).map((e) => ({ exerciseId: e.exerciseId, setIndex, block })),
    ).flat(),
  );
  return { version: 2, prescription, plan, order, logged: [], tags: [], dropped: [] };
};

/** Throws a RangeError for a set the engine would reject, or an RIR above `MAX_LOGGED_RIR`. */
export const assertLoggable = (set: LoggedSet): void => {
  const problem = setProblem(set) ?? (set.rir > MAX_LOGGED_RIR ? `RIR must be at most ${MAX_LOGGED_RIR}, got ${set.rir}` : null);
  if (problem) throw new RangeError(problem);
};

/** Logs the set for the next slot. Throws like `assertLoggable`. */
export const logSet = (s: InProgress, set: LoggedSet): InProgress => {
  assertLoggable(set);
  return s.logged.length < s.order.length ? { ...s, logged: [...s.logged, set] } : s;
};

export const setRoughNight = (s: InProgress, on: boolean): InProgress => ({
  ...s,
  tags: [...s.tags.filter((t) => t !== ROUGH_NIGHT), ...(on ? [ROUGH_NIGHT] : [])],
});

const loggedFor = (s: InProgress, id: ExerciseId): LoggedSet[] => s.logged.filter((_, i) => s.order[i]?.exerciseId === id);

/** How many sets `id` has today, logged and to do. */
export const plannedFor = (s: InProgress, id: ExerciseId): number => s.order.filter((o) => o.exerciseId === id).length;

/** The sets from the latest-dated session that logged `id`; on a tie, the later one in `history`. */
const lastTime = (history: readonly LoggedSession[], id: ExerciseId): readonly LoggedSet[] | undefined => {
  let latest: LoggedSession | undefined;
  for (const session of history) {
    if (session.exercises.some((e) => e.exerciseId === id) && (!latest || session.date >= latest.date)) latest = session;
  }
  return latest?.exercises.find((e) => e.exerciseId === id)?.sets;
};

/** The next set to log with its prefilled values, or `null` once every set is logged. */
export const upNext = (s: InProgress, history: readonly LoggedSession[]): UpNext | null => {
  const slot = s.order[s.logged.length];
  if (!slot) return null;
  const exercise = s.prescription.exercises.find((e) => e.exerciseId === slot.exerciseId);
  if (!exercise) throw new Error(`Slot exercise "${slot.exerciseId}" is not in the prescription`);
  const previous = lastTime(history, slot.exerciseId);
  const sameSet = previous?.[slot.setIndex];
  return {
    slot,
    exercise,
    weight: loggedFor(s, slot.exerciseId).at(-1)?.weight ?? exercise.weight,
    reps: sameSet?.reps ?? exercise.targetReps,
    last: sameSet ?? previous?.at(-1) ?? null,
    planned: plannedFor(s, slot.exerciseId),
  };
};

/** A move of the day with the sets logged for it so far, each judged against the move's target. */
export type DayMove = {
  readonly exercise: PrescribedExercise;
  readonly sets: readonly { readonly set: LoggedSet; readonly hit: boolean }[];
  /** How many sets the move has today, an added set included. 0 once skipped. */
  readonly planned: number;
  /** The move this one was swapped in for. */
  readonly replaces?: PrescribedExercise | undefined;
};

const prescribed = (s: InProgress, id: ExerciseId): PrescribedExercise[] => s.prescription.exercises.filter((e) => e.exerciseId === id);

/** Every move of the day in the order the workout runs them, then the moves skipped. A move swapped out gives way to its replacement. */
export const dayMoves = (s: InProgress): DayMove[] => {
  const ids = [...new Set(s.order.map((o) => o.exerciseId)), ...s.dropped.flatMap((d) => (d.kind === "skipped" ? [d.exerciseId] : []))];
  return ids.flatMap((id) => {
    const from = s.dropped.find((d) => d.kind === "swapped" && d.to === id)?.exerciseId;
    return prescribed(s, id).map((exercise) => ({
      exercise,
      sets: loggedFor(s, id).map((set) => ({ set, hit: hitsTarget(set, exercise, s.prescription.mode) })),
      planned: plannedFor(s, id),
      replaces: from === undefined ? undefined : prescribed(s, from)[0],
    }));
  });
};

/** The session to save: each move with a logged set, in the order first logged. `null` when nothing was logged. */
export const toLoggedSession = (s: InProgress): LoggedSession | null => {
  const ids = [...new Set(s.order.slice(0, s.logged.length).map((o) => o.exerciseId))];
  if (ids.length === 0) return null;
  return { date: s.prescription.date, letter: s.prescription.letter, exercises: ids.map((exerciseId) => ({ exerciseId, sets: loggedFor(s, exerciseId) })), tags: s.tags };
};

/** The saved workout record is from a newer app or is damaged. It stays stored as it is, so no logged set is lost. */
export class UnreadableWorkout extends Error {
  override readonly name = "UnreadableWorkout";
}

const isSlot = (v: unknown): v is SetSlot => isRecord(v) && typeof v.exerciseId === "string" && Number.isInteger(v.setIndex) && Number.isInteger(v.block);
const isSet = (v: unknown): v is LoggedSet => isRecord(v) && setProblem(v as LoggedSet) === null;

/**
 * The workout in progress in a stored record, or null when none is stored. A version 1 record, saved before moves could be
 * skipped or swapped, reads as version 2 with nothing dropped, keeping its sets, plan and tags. Throws UnreadableWorkout for
 * any other version or a record whose sets cannot be read, and the record stays stored.
 */
export const readInProgress = (v: unknown): InProgress | null => {
  if (v === undefined || v === null) return null;
  const damaged = new UnreadableWorkout("The saved workout is damaged and cannot be resumed. It is kept on this device as it was.");
  if (!isRecord(v)) throw damaged;
  const { version } = v;
  if (version !== 1 && version !== 2)
    throw new UnreadableWorkout(`The saved workout has save version ${String(version)}, and this app reads 1 and 2. Update the app to resume it.`);
  if (
    !isRecord(v.prescription) ||
    !Array.isArray(v.prescription.exercises) ||
    !Array.isArray(v.order) ||
    !v.order.every(isSlot) ||
    !Array.isArray(v.logged) ||
    !v.logged.every(isSet) ||
    v.logged.length > v.order.length ||
    !Array.isArray(v.tags) ||
    (version === 2 && !Array.isArray(v.dropped))
  ) {
    throw damaged;
  }
  // Shape checked above as far as the app reads it; the rest was written by this app.
  const workout = v as unknown as InProgress;
  return version === 1 ? { ...workout, version: 2, dropped: [] } : workout;
};

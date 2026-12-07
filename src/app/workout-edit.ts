import type { ExerciseId, LoggedSet, PrescribedExercise } from "../engine/types.ts";
import { assertLoggable, plannedFor, type InProgress, type SetSlot } from "./workout.ts";

// Changes the lifter makes to the workout in progress. Each returns the workout unchanged when the change does not apply,
// so a stale tap is harmless. Logged slots (`order` before `logged.length`) never move: only the sets still to do change.

const done = (s: InProgress): readonly SetSlot[] => s.order.slice(0, s.logged.length);
const toDo = (s: InProgress): readonly SetSlot[] => s.order.slice(s.logged.length);
/** The index of the last slot `match` takes, or -1. */
const lastIndex = (order: readonly SetSlot[], match: (o: SetSlot) => boolean): number => {
  for (let i = order.length - 1; i >= 0; i--) if (match(order[i]!)) return i;
  return -1;
};
const target = (s: InProgress, id: ExerciseId): PrescribedExercise | undefined => s.prescription.exercises.find((e) => e.exerciseId === id);

/** Whether `id` has a logged set. */
export const isStarted = (s: InProgress, id: ExerciseId): boolean => done(s).some((o) => o.exerciseId === id);

/** The move whose set was logged last. */
export const lastLogged = (s: InProgress): ExerciseId | undefined => s.order[s.logged.length - 1]?.exerciseId;

/** Takes back the last logged set: its slot is up next again. */
export const undoLast = (s: InProgress): InProgress => (s.logged.length === 0 ? s : { ...s, logged: s.logged.slice(0, -1) });

/** Replaces the last logged set. Throws like `logSet` for a set it would refuse. */
export const editLast = (s: InProgress, set: LoggedSet): InProgress => {
  assertLoggable(set);
  return s.logged.length === 0 ? s : { ...s, logged: [...s.logged.slice(0, -1), set] };
};

/**
 * Takes a move with no set logged out of the workout. It records nothing, so the session leaves it out. The last move left
 * stays while nothing is logged: a workout with nothing to do and nothing logged is left with Back instead.
 */
export const skip = (s: InProgress, id: ExerciseId): InProgress => {
  if (isStarted(s, id) || !toDo(s).some((o) => o.exerciseId === id)) return s;
  if (s.logged.length === 0 && toDo(s).every((o) => o.exerciseId === id)) return s;
  return { ...s, order: s.order.filter((o, i) => i < s.logged.length || o.exerciseId !== id), dropped: [...s.dropped, { kind: "skipped", exerciseId: id }] };
};

/** Puts a skipped move back at the end of the workout, as straight sets. */
export const putBack = (s: InProgress, id: ExerciseId): InProgress => {
  const exercise = target(s, id);
  if (!exercise || !s.dropped.some((d) => d.kind === "skipped" && d.exerciseId === id)) return s;
  const block = Math.max(-1, ...s.order.map((o) => o.block)) + 1;
  const slots = Array.from({ length: exercise.targetSets }, (_, setIndex) => ({ exerciseId: id, setIndex, block }));
  return { ...s, order: [...s.order, ...slots], dropped: s.dropped.filter((d) => d.exerciseId !== id) };
};

/** Adds a set past the prescribed ones to `id`, after the last set of its block, or up next once that block is done. */
export const addSet = (s: InProgress, id: ExerciseId): InProgress => {
  const mine = s.order.filter((o) => o.exerciseId === id);
  const block = mine[0]?.block;
  if (block === undefined) return s;
  const at = Math.max(lastIndex(s.order, (o) => o.block === block) + 1, s.logged.length);
  const slot = { exerciseId: id, setIndex: Math.max(...mine.map((o) => o.setIndex)) + 1, block };
  return { ...s, order: [...s.order.slice(0, at), slot, ...s.order.slice(at)] };
};

/** The index in `order` of the last set added to `id` that is still to do, or -1. */
const addedToDo = (s: InProgress, id: ExerciseId): number => {
  const sets = target(s, id)?.targetSets ?? Number.POSITIVE_INFINITY;
  const i = lastIndex(s.order, (o) => o.exerciseId === id && o.setIndex >= sets);
  return i >= s.logged.length && s.order[i]?.setIndex === plannedFor(s, id) - 1 ? i : -1;
};

export const hasAddedToDo = (s: InProgress, id: ExerciseId): boolean => addedToDo(s, id) >= 0;

/** Takes back the last set added to `id`, when it is still to do. */
export const removeAddedSet = (s: InProgress, id: ExerciseId): InProgress => {
  const i = addedToDo(s, id);
  return i < 0 ? s : { ...s, order: s.order.filter((_, j) => j !== i) };
};

/** The blocks still to do with no set logged, in the order they run: each is the moves it holds. Only these reorder. */
export const reorderable = (s: InProgress): ExerciseId[][] => {
  const started = new Set(done(s).map((o) => o.block));
  const blocks = [...new Set(toDo(s).map((o) => o.block))].filter((b) => !started.has(b));
  return blocks.map((b) => [...new Set(toDo(s).flatMap((o) => (o.block === b ? [o.exerciseId] : [])))]);
};

/**
 * Moves the not-yet-started block holding `id` one place earlier (-1) or later (+1) among the others. Sets still to do in a
 * started block run first, then the not-yet-started blocks in their new order. Blocks are numbered again in run order.
 */
export const move = (s: InProgress, id: ExerciseId, by: -1 | 1): InProgress => {
  const started = new Set(done(s).map((o) => o.block));
  const free = toDo(s).filter((o) => !started.has(o.block));
  const blocks = [...new Set(free.map((o) => o.block))];
  const from = blocks.indexOf(free.find((o) => o.exerciseId === id)?.block ?? -1);
  const to = from + by;
  if (from < 0 || to < 0 || to >= blocks.length) return s;
  const moved = [...blocks];
  [moved[from], moved[to]] = [blocks[to]!, blocks[from]!];
  const numbers = [...blocks].sort((a, b) => a - b);
  const renumber = new Map(moved.map((b, i) => [b, numbers[i]!]));
  const rest = moved.flatMap((b) => free.filter((o) => o.block === b).map((o) => ({ ...o, block: renumber.get(b)! })));
  return { ...s, order: [...done(s), ...toDo(s).filter((o) => started.has(o.block)), ...rest] };
};

/**
 * Swaps a move with no set logged for `to`, prescribed from its own history. `to` takes the move's sets in its place, as
 * many as the move had, and logs under its own id; the move records nothing. A move swapped in is swapped again in place
 * of the day's own move, and swapping back to that move restores it. A move already in the workout cannot come in.
 */
export const swap = (s: InProgress, id: ExerciseId, to: PrescribedExercise): InProgress => {
  const from = target(s, id);
  if (!from || to.exerciseId === id || isStarted(s, id) || !toDo(s).some((o) => o.exerciseId === id)) return s;
  const earlier = s.dropped.find((d) => d.kind === "swapped" && d.to === id);
  const original = earlier?.exerciseId ?? id;
  if (to.exerciseId !== original && target(s, to.exerciseId)) return s;
  const order = s.order.map((o, i) => (i >= s.logged.length && o.exerciseId === id ? { ...o, exerciseId: to.exerciseId } : o));
  // The move swapped in before, which never logged a set, leaves the workout.
  const exercises = earlier ? s.prescription.exercises.filter((e) => e.exerciseId !== id) : s.prescription.exercises;
  const dropped = s.dropped.filter((d) => d !== earlier);
  if (to.exerciseId === original) return { ...s, prescription: { ...s.prescription, exercises }, order, dropped };
  const { substitutedFrom: _bridge, ...incoming } = to;
  return {
    ...s,
    prescription: { ...s.prescription, exercises: [...exercises, { ...incoming, targetSets: from.targetSets }] },
    order,
    dropped: [...dropped, { kind: "swapped", exerciseId: original, to: to.exerciseId }],
  };
};

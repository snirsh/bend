import { prescribeDay } from "./prescribe.ts";
import type { CalendarDate, ExerciseId, LoggedSession, Plan, PrescribedExercise } from "./types.ts";

/**
 * What a session on `today` prescribes catalog move `id` from its own history, whatever day lists it, as when it stands in
 * for another move: the prescription of a day that holds only that move, with no bridge swap to replace it.
 */
export const prescribeExercise = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate, id: ExerciseId): PrescribedExercise => {
  const alone: Plan = { ...plan, days: { ...plan.days, A: { letter: "A", blocks: [{ kind: "straight", exercise: id }] } }, bridgeSwaps: [] };
  const [exercise] = prescribeDay(history, alone, today, "A").exercises;
  if (!exercise) throw new Error(`No prescription for exercise "${id}"`);
  return exercise;
};

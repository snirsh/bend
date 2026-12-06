import { INCREMENTS_KG, MODE } from "./config.ts";
import { classifyModes } from "./mode.ts";
import { atLeastOneStep, progression, type CountedSession, type Progression } from "./progression.ts";
import { slots } from "./slots.ts";
import type { CalendarDate, Exercise, ExerciseId, LoggedSession, Mode, Plan, PrescribedExercise, Prescription, SessionLetter } from "./types.ts";
import { validateHistory } from "./validate.ts";

const NEXT_LETTER: Readonly<Record<SessionLetter, SessionLetter>> = { A: "B", B: "C", C: "A" };
const FLOAT_SLACK = 1e-9;

type Dose = Pick<PrescribedExercise, "targetSets" | "targetReps" | "weight" | "targetRpe">;

const scaleDown = (kg: number | null, factor: number, increment: number): number | null =>
  kg === null ? null : atLeastOneStep(Math.floor((kg * factor) / increment + FLOAT_SLACK) * increment, kg, increment);

const dose = (exercise: Exercise, mode: Mode, base: Progression): Dose => {
  const increment = INCREMENTS_KG[exercise.equipment];
  const targetReps = exercise.repRange.min;
  switch (mode) {
    case "normal":
      return { targetSets: exercise.sets, targetReps: base.targetReps, weight: base.weight };
    case "deload":
      return {
        targetSets: Math.max(1, exercise.sets - 1),
        targetReps,
        weight: scaleDown(base.weight, MODE.deloadFactor, increment),
      };
    case "bridge": {
      const targetSets = Math.min(MODE.bridgeSets, exercise.sets);
      return exercise.category === "compound"
        ? {
            targetSets,
            targetReps,
            weight: scaleDown(base.weight, MODE.bridgeCompoundFactor, increment),
            targetRpe: MODE.bridgeRpe,
          }
        : { targetSets, targetReps, weight: scaleDown(base.weight, MODE.bridgeIsolationFactor, increment) };
    }
  }
};

// Array.prototype.sort is stable, so same-date sessions keep their input order.
const byDate = (history: readonly LoggedSession[]): LoggedSession[] => [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

/** Each session with whether progression counts it, and the mode a session on `today` runs in. Throws a RangeError for a history the engine refuses. */
const counting = (history: readonly LoggedSession[], today: CalendarDate): { counted: CountedSession[]; mode: Mode } => {
  validateHistory(history);
  const sessions = byDate(history);
  const modes = classifyModes(
    sessions.map((s) => s.date),
    today,
  );
  const counted = sessions.map((session, i) => ({
    session,
    counted: modes.history[i] === "normal" && !session.tags.includes("rough-night"),
  }));
  return { counted, mode: modes.today };
};

const prescribed = (exercise: Exercise, mode: Mode, counted: readonly CountedSession[]): PrescribedExercise => ({
  exerciseId: exercise.id,
  name: exercise.name,
  repRange: exercise.repRange,
  ...dose(exercise, mode, progression(exercise, counted)),
});

const inCatalog = (plan: Plan, id: ExerciseId, where: string): Exercise => {
  const exercise = plan.catalog.find((e) => e.id === id);
  if (!exercise) throw new Error(`Unknown exercise id "${id}" ${where}`);
  return exercise;
};

/**
 * The prescription for session `letter` on `today`, whichever letter is next: the mode comes from the dates and each
 * exercise's weight from its own history, so any letter gets the sets and weights it would get as the next session.
 */
export const prescribeDay = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate, letter: SessionLetter): Prescription => {
  const { counted, mode } = counting(history, today);
  const exercises = slots(plan.days[letter], mode, plan).map((slot): PrescribedExercise => ({
    ...slot,
    ...prescribed(inCatalog(plan, slot.exerciseId, `on plan day ${letter}`), mode, counted),
  }));
  return { date: today, letter, mode, exercises };
};

/** What a session on `today` prescribes catalog move `id` from its own history, whatever day lists it, as when it stands in for another move. */
export const prescribeExercise = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate, id: ExerciseId): PrescribedExercise => {
  const { counted, mode } = counting(history, today);
  return prescribed(inCatalog(plan, id, "in the plan's catalog"), mode, counted);
};

export const nextSession = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate): Prescription => {
  const last = byDate(history).at(-1);
  return prescribeDay(history, plan, today, last ? NEXT_LETTER[last.letter] : "A");
};

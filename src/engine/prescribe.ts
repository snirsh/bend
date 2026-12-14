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

/**
 * The prescription for session `letter` on `today`, whichever letter is next: the mode comes from the dates and each
 * exercise's weight from its own history, so any letter gets the sets and weights it would get as the next session. An
 * exercise the history never logged starts from its `seed` weight, scaled by the mode like any other; the seed never
 * touches the letter or the mode.
 */
export const prescribeDay = (
  history: readonly LoggedSession[],
  plan: Plan,
  today: CalendarDate,
  letter: SessionLetter,
  seed?: ReadonlyMap<ExerciseId, number>,
): Prescription => {
  validateHistory(history);
  const sessions = byDate(history);
  const modes = classifyModes(
    sessions.map((s) => s.date),
    today,
  );
  const counted: CountedSession[] = sessions.map((session, i) => ({
    session,
    counted: modes.history[i] === "normal" && !session.tags.includes("rough-night"),
  }));
  const catalog = new Map(plan.catalog.map((e) => [e.id, e]));
  const exercises = slots(plan.days[letter], modes.today, plan).map((slot): PrescribedExercise => {
    const exercise = catalog.get(slot.exerciseId);
    if (!exercise) throw new Error(`Unknown exercise id "${slot.exerciseId}" on plan day ${letter}`);
    return {
      ...slot,
      name: exercise.name,
      repRange: exercise.repRange,
      ...dose(exercise, modes.today, progression(exercise, counted, seed)),
    };
  });
  return { date: today, letter, mode: modes.today, exercises };
};

export const nextSession = (history: readonly LoggedSession[], plan: Plan, today: CalendarDate, seed?: ReadonlyMap<ExerciseId, number>): Prescription => {
  const last = byDate(history).at(-1);
  return prescribeDay(history, plan, today, last ? NEXT_LETTER[last.letter] : "A", seed);
};

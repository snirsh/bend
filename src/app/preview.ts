import { nextSession, prescribeDay } from "../engine/prescribe.ts";
import type { CalendarDate, LoggedSession, Mode, Plan, PrescribedExercise, Prescription, SessionLetter } from "../engine/types.ts";
import { isTrainingDay, type WeekSettings } from "../plan/week.ts";
import type { MovementCue } from "./cues.ts";
import { notesFor, type TrainerNote } from "./trainer-notes.ts";

/**
 * What today's start control is. The engine refuses the history, say after the device clock moved back past a session.
 * The next session's plan day has no exercises yet. Or it starts, as the primary action on a training day with nothing
 * logged yet, and "anyway" on a rest day or once a session is logged today.
 */
export type StartRule =
  | { readonly kind: "start"; readonly letter: SessionLetter; readonly anyway: boolean }
  | { readonly kind: "empty"; readonly letter: SessionLetter }
  | { readonly kind: "refused"; readonly message: string };

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const todaysStart = (history: readonly LoggedSession[], plan: Plan, week: WeekSettings, today: CalendarDate): StartRule => {
  let letter: SessionLetter;
  try {
    letter = nextSession(history, plan, today).letter;
  } catch (e) {
    return { kind: "refused", message: messageOf(e) };
  }
  if (plan.days[letter].blocks.length === 0) return { kind: "empty", letter };
  return { kind: "start", letter, anyway: history.some((s) => s.date === today) || !isTrainingDay(week, today) };
};

/** An exercise as the workout would prescribe it today. `weight` is `null` when it was never logged. */
export type PreviewExercise = Pick<PrescribedExercise, "exerciseId" | "name" | "repRange" | "weight" | "targetRpe"> & {
  readonly sets: number;
  readonly cue: MovementCue | null;
};

/**
 * Session `letter` as it would run today, read-only. `start` is set only when the letter is the one today's start control
 * opens. A plan day with no exercises yet is ready with none.
 */
export type DayPreview =
  | {
      readonly kind: "ready";
      readonly letter: SessionLetter;
      readonly mode: Mode;
      readonly exercises: readonly PreviewExercise[];
      readonly notes: readonly TrainerNote[];
      readonly start: { readonly anyway: boolean } | null;
    }
  | { readonly kind: "refused"; readonly letter: SessionLetter; readonly message: string };

export const previewDay = (
  history: readonly LoggedSession[],
  plan: Plan,
  week: WeekSettings,
  today: CalendarDate,
  letter: SessionLetter,
  notes: readonly TrainerNote[],
  cues: ReadonlyMap<string, MovementCue>,
): DayPreview => {
  let prescription: Prescription;
  try {
    prescription = prescribeDay(history, plan, today, letter);
  } catch (e) {
    return { kind: "refused", letter, message: messageOf(e) };
  }
  const start = todaysStart(history, plan, week, today);
  return {
    kind: "ready",
    letter,
    mode: prescription.mode,
    exercises: prescription.exercises.map(({ exerciseId, name, repRange, weight, targetRpe, targetSets }) => ({
      exerciseId,
      name,
      repRange,
      weight,
      ...(targetRpe === undefined ? {} : { targetRpe }),
      sets: targetSets,
      cue: cues.get(exerciseId) ?? null,
    })),
    notes: notesFor(notes, letter, today),
    start: start.kind === "start" && start.letter === letter ? { anyway: start.anyway } : null,
  };
};

import { nextSession, prescribeDay } from "../engine/prescribe.ts";
import { sheetSeed, type Spreadsheet } from "./spreadsheet.ts";
import type { CalendarDate, LoggedSession, Mode, Plan, PrescribedExercise, Prescription, SessionLetter } from "../engine/types.ts";
import { isTrainingDay, weekSlots, type WeekSettings } from "../plan/week.ts";
import type { MovementCue } from "./cues.ts";
import { notesFor, type TrainerNote } from "./trainer-notes.ts";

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

/** The preview Up next opens, with the index of its tile on This Week when the week still has one for it. */
export type NextPreview = { readonly letter: SessionLetter; readonly slot?: number };

/**
 * The session Start would open, as tapping its tile opens it. When the engine refuses the history there is no such
 * session, so it is the week's first tile still to do. A week with every tile done has no tile for it, and a refused
 * history with every tile done has nothing to open.
 */
export const nextPreview = (history: readonly LoggedSession[], plan: Plan, week: WeekSettings, today: CalendarDate): NextPreview | null => {
  const slots = weekSlots(history, week, today);
  const slot = slots.findIndex((s) => s.status !== "done");
  const pending = slots[slot];
  const start = todaysStart(history, plan, week, today);
  if (start.kind === "refused") return pending ? { letter: pending.letter, slot } : null;
  return pending?.letter === start.letter ? { letter: start.letter, slot } : { letter: start.letter };
};

/**
 * What the engine prescribes each move of `session` the next time its day comes round, from `history` holding the session.
 * Empty when the engine refuses the history.
 */
export const nextTargets = (history: readonly LoggedSession[], plan: Plan, session: LoggedSession, today: CalendarDate): readonly PrescribedExercise[] => {
  try {
    return prescribeDay(history, plan, today, session.letter).exercises.filter((e) => session.exercises.some((l) => l.exerciseId === e.exerciseId));
  } catch {
    return [];
  }
};

export type PreviewExercise = Pick<PrescribedExercise, "exerciseId" | "name" | "repRange" | "weight" | "targetRpe"> & {
  readonly sets: number;
  readonly cue: MovementCue | null;
};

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
  sheets?: Spreadsheet,
): DayPreview => {
  let prescription: Prescription;
  try {
    prescription = prescribeDay(history, plan, today, letter, sheets && sheetSeed(sheets, plan));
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

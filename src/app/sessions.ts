import { exerciseId, type CalendarDate, type ExerciseId, type LoggedSession, type SessionLetter } from "../engine/types.ts";
import { byDate } from "../plan/week.ts";
import { sessionKey } from "./backup.ts";
import type { SheetSession } from "./history-sync.ts";
import type { LiftSession } from "./progress.ts";

export type SessionRow = {
  readonly key: string;
  readonly date: CalendarDate;
  /** null for a spreadsheet session the sheet gave no rotation letter. */
  readonly letter: SessionLetter | null;
  readonly sets: number;
  /** From the spreadsheet: history only, never logged in the app. */
  readonly sheet: boolean;
};

export const setCount = (session: Pick<LoggedSession | SheetSession, "exercises">): number => session.exercises.reduce((n, e) => n + e.sets.length, 0);

/** A spreadsheet session's key in the list. A session key is JSON text, which starts with "[", so the two never meet. */
export const sheetKey = (sheet: SheetSession): string => `sheet ${sheet.seq}`;

/** The lift a spreadsheet exercise counts toward: its exercise id, or for an exercise the sheet named only, its name. */
export const liftOf = (exercise: SheetSession["exercises"][number]): ExerciseId => exercise.exerciseId ?? exerciseId(exercise.name);

/** A spreadsheet session as the lift trends read it. */
export const sheetLifts = (sheet: SheetSession): LiftSession => ({ date: sheet.date, exercises: sheet.exercises.map((e) => ({ exerciseId: liftOf(e), sets: e.sets })) });

/** What the lift trends read, oldest first: on one date the spreadsheet's sessions before the app's, as sessionRows lists them. */
export const liftSessions = (history: readonly LoggedSession[], sheets: readonly SheetSession[]): readonly LiftSession[] => [...sheets.map(sheetLifts), ...history];

/** Newest first: the sessions on this device and the spreadsheet sessions. On one date, app sessions come first. */
export const sessionRows = (history: readonly LoggedSession[], sheets: readonly SheetSession[] = []): readonly SessionRow[] =>
  byDate<SessionRow>([
    ...sheets.map((s) => ({ key: sheetKey(s), date: s.date, letter: s.letter, sets: setCount(s), sheet: true })),
    ...history.map((s) => ({ key: sessionKey(s), date: s.date, letter: s.letter, sets: setCount(s), sheet: false })),
  ]).reverse();

export const findSession = (history: readonly LoggedSession[], key: string): LoggedSession | null => history.find((s) => sessionKey(s) === key) ?? null;

export const findSheet = (sheets: readonly SheetSession[], key: string): SheetSession | null => sheets.find((s) => sheetKey(s) === key) ?? null;

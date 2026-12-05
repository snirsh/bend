import type { CalendarDate, LoggedSession, SessionLetter } from "../engine/types.ts";
import { byDate } from "../plan/week.ts";
import { sessionKey } from "./backup.ts";

/** A logged session in the history list. `key` is its `sessionKey`, unique among stored sessions. */
export type SessionRow = {
  readonly key: string;
  readonly date: CalendarDate;
  readonly letter: SessionLetter;
  readonly sets: number;
  readonly session: LoggedSession;
};

export const setCount = (session: LoggedSession): number => session.exercises.reduce((n, e) => n + e.sets.length, 0);

/** Newest first: the engine's date order reversed, so of two sessions on one date the one stored later comes first. */
export const sessionRows = (history: readonly LoggedSession[]): readonly SessionRow[] =>
  byDate(history)
    .reverse()
    .map((session) => ({ key: sessionKey(session), date: session.date, letter: session.letter, sets: setCount(session), session }));

export const findSession = (history: readonly LoggedSession[], key: string): LoggedSession | null => history.find((s) => sessionKey(s) === key) ?? null;

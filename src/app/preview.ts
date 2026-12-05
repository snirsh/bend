import { nextSession } from "../engine/prescribe.ts";
import type { CalendarDate, LoggedSession, Plan, SessionLetter } from "../engine/types.ts";
import { isTrainingDay, type WeekSettings } from "../plan/week.ts";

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

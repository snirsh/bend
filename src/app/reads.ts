import { calendarDate } from "../engine/dates.ts";
import type { CalendarDate } from "../engine/types.ts";
import type { Auth } from "./server.ts";

// The app's background reads, the trainer feed and GET /api/progress, share how a body is parsed and which answer lands.

export const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `undefined` when the value is neither null nor a real YYYY-MM-DD date. */
export const dateOrNull = (v: unknown): CalendarDate | null | undefined => {
  if (v === null) return null;
  try {
    return typeof v === "string" ? calendarDate(v) : undefined;
  } catch {
    return undefined;
  }
};

/** A read's answer as last landed: the sign-in it was read under, which read it was in the order the reads started, and its value. */
export type Landed<T> = { readonly auth: Auth; readonly read: number; readonly value: T };

/**
 * Applies the answer to read number `read` under `auth`. A failed read (`null`) changes nothing, so what is on screen stays.
 * An answer older than the one that landed for the same sign-in is dropped. An older answer still lands after a newer
 * read failed, and the first answer under a new sign-in replaces whatever the last one read.
 */
export const land = <T>(state: Landed<T> | null, auth: Auth, read: number, body: unknown, parse: (body: unknown) => T): Landed<T> | null => {
  if (body === null) return state;
  if (state && state.auth === auth && read < state.read) return state;
  return { auth, read, value: parse(body) };
};

/** What to show while `auth` is current: null unless it was read under this same sign-in. */
export const shownFor = <T>(state: Landed<T> | null, auth: Auth): T | null => (state?.auth === auth ? state.value : null);

import { calendarDate } from "../engine/dates.ts";
import type { CalendarDate, SessionLetter } from "../engine/types.ts";
import type { Auth } from "./server.ts";
import { weekStart } from "../plan/week.ts";

/** A note from the trainer, as GET /api/trainer/feed lists it. */
export type TrainerNote = {
  readonly id: string;
  readonly kind: "pre" | "review" | "week";
  readonly letter: SessionLetter | null;
  /** The Sunday of the week a "week" note is about. */
  readonly weekStart: CalendarDate | null;
  /** Plain text, line breaks kept. */
  readonly body: string;
  /** ISO timestamp. */
  readonly createdAt: string;
};

const KINDS: readonly TrainerNote["kind"][] = ["pre", "review", "week"];
const LETTERS: readonly SessionLetter[] = ["A", "B", "C"];

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const isKind = (v: unknown): v is TrainerNote["kind"] => KINDS.some((k) => k === v);
const isLetter = (v: unknown): v is SessionLetter => LETTERS.some((l) => l === v);

/** `undefined` when the value is neither null nor a real YYYY-MM-DD date. */
const dateOrNull = (v: unknown): CalendarDate | null | undefined => {
  if (v === null) return null;
  try {
    return typeof v === "string" ? calendarDate(v) : undefined;
  } catch {
    return undefined;
  }
};

const parseNote = (raw: unknown): TrainerNote | null => {
  if (!isRecord(raw) || raw.author !== "trainer") return null;
  const { id, kind, letter, body, createdAt } = raw;
  const week = dateOrNull(raw.weekStart);
  if (typeof id !== "string" || id === "" || !isKind(kind) || week === undefined) return null;
  if (letter !== null && !isLetter(letter)) return null;
  if (typeof body !== "string" || body.trim() === "") return null;
  if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) return null;
  return { id, kind, letter, weekStart: week, body, createdAt };
};

/** The trainer's notes in a feed body. Anything malformed, and notes Snir wrote, are dropped rather than thrown on. */
export const parseFeedNotes = (body: unknown): readonly TrainerNote[] => {
  if (!isRecord(body) || !Array.isArray(body.notes)) return [];
  return body.notes.flatMap((raw: unknown) => parseNote(raw) ?? []);
};

/**
 * Newest first, at most `limit`: the notes for session `letter`, and the "week" notes for the week of `today`. A review
 * note the trainer tied to a session but not to a letter matches neither.
 */
export const notesFor = (notes: readonly TrainerNote[], letter: SessionLetter, today: CalendarDate, limit = 2): readonly TrainerNote[] => {
  const sunday = weekStart(today);
  return notes
    .filter((note) => note.letter === letter || (note.kind === "week" && note.weekStart === sunday))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
};

/** The notes as last read: the sign-in they were read under and which read it was, in the order the reads started. */
export type FeedState = { readonly auth: Auth; readonly read: number; readonly notes: readonly TrainerNote[] };

/**
 * Applies the answer to read number `read` under `auth`. A failed read (`null`) changes nothing, so notes on screen stay.
 * An answer older than the one that landed for the same sign-in is dropped. An older answer still lands after a newer
 * read failed, and the first answer under a new sign-in replaces whatever the last one read.
 */
export const feedAnswer = (state: FeedState | null, auth: Auth, read: number, body: unknown): FeedState | null => {
  if (body === null) return state;
  if (state && state.auth === auth && read < state.read) return state;
  return { auth, read, notes: parseFeedNotes(body) };
};

const NO_NOTES: readonly TrainerNote[] = [];

/** The notes to show while `auth` is current: none unless they were read under this same sign-in. */
export const notesShown = (state: FeedState | null, auth: Auth): readonly TrainerNote[] => (state?.auth === auth ? state.notes : NO_NOTES);

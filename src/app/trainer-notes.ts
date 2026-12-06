import type { CalendarDate, SessionLetter } from "../engine/types.ts";
import { weekStart, type Weekday } from "../plan/week.ts";
import { dateOrNull, isRecord } from "./reads.ts";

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

const isKind = (v: unknown): v is TrainerNote["kind"] => KINDS.some((k) => k === v);
const isLetter = (v: unknown): v is SessionLetter => LETTERS.some((l) => l === v);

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
    .filter((note) => (note.kind === "week" ? note.weekStart === sunday : note.letter === letter))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
};

/** An open question asking Snir to accept or reject the trainer's proposed plan, with what the proposal sets. */
export type PlanApproval = {
  readonly questionId: string;
  /** Plain text, line breaks kept. */
  readonly body: string;
  readonly reason: string | null;
  /** The Sunday the plan starts, or null when the proposal names none. */
  readonly effectiveWeek: CalendarDate | null;
  readonly trainingDays: readonly Weekday[];
  readonly slotsPerWeek: number;
};

const isWeekday = (v: unknown): v is Weekday => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6;

const parseApproval = (raw: unknown): PlanApproval | null => {
  if (!isRecord(raw) || raw.kind !== "plan-approval" || !isRecord(raw.proposal)) return null;
  if (!Array.isArray(raw.answers) || raw.answers.length > 0) return null;
  const { id, body } = raw;
  const { reason, trainingDays, slotsPerWeek } = raw.proposal;
  const effectiveWeek = dateOrNull(raw.proposal.effectiveWeek);
  if (typeof id !== "string" || id === "" || typeof body !== "string" || body.trim() === "" || effectiveWeek === undefined) return null;
  if (!Array.isArray(trainingDays) || trainingDays.length === 0 || !trainingDays.every(isWeekday)) return null;
  if (typeof slotsPerWeek !== "number" || !Number.isInteger(slotsPerWeek) || slotsPerWeek < 1) return null;
  return { questionId: id, body, reason: typeof reason === "string" && reason.trim() !== "" ? reason : null, effectiveWeek, trainingDays, slotsPerWeek };
};

/** The plan-approval questions in a feed body that have no answer yet. Anything malformed, and ordinary questions, are dropped. */
export const parsePlanApprovals = (body: unknown): readonly PlanApproval[] => {
  if (!isRecord(body) || !Array.isArray(body.openQuestions)) return [];
  return body.openQuestions.flatMap((raw: unknown) => parseApproval(raw) ?? []);
};

import { exerciseId, type CalendarDate, type ExerciseId, type Plan, type SessionLetter } from "../engine/types.ts";
import { dateOrNull, isRecord } from "./reads.ts";

/**
 * A spreadsheet session as GET /api/sessions/spreadsheet sends it: history for Progress to show. The engine sees it only
 * through `sheetSeed`, as a starting weight for an exercise the app never logged, never for rotation, mode or sync. It is
 * read and stored apart from the app's sessions and the sync, so the rotation, mode, sync and backup never see it.
 * A weight is the kilograms the sheet holds, sent as numeric text and read here exactly.
 */
export type SheetSession = {
  readonly seq: number;
  readonly date: CalendarDate;
  readonly letter: SessionLetter | null;
  readonly exercises: readonly {
    readonly exerciseId: ExerciseId | null;
    readonly name: string;
    /** `basis` "combined": the answer marks the weight as both hands together, so a dumbbell weight is not one hand's. */
    readonly sets: readonly { readonly weight: number; readonly reps: number; readonly basis?: "combined" }[];
  }[];
};

/**
 * Where reading the spreadsheet history stands: not asked for yet, being read, read and stored, read but its copy could not
 * be stored on this device, or the last read failed.
 */
export type SheetState = "idle" | "loading" | "loaded" | "unsaved" | "failed";

/** The last answer that read: every spreadsheet session it held, and whether the server left some out. */
export type Spreadsheet = { readonly sessions: readonly SheetSession[]; readonly truncated: boolean };

const WEIGHT = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isLetter = (v: unknown): v is SessionLetter => v === "A" || v === "B" || v === "C";
const isName = (v: unknown): v is string => typeof v === "string" && v !== "";

/** One session of the answer, or null when any part of it is not what server/spreadsheet.ts sends. */
export const readSheet = (raw: unknown): SheetSession | null => {
  if (!isRecord(raw) || !isWhole(raw.seq) || raw.seq < 1 || !Array.isArray(raw.exercises)) return null;
  const date = dateOrNull(raw.date);
  const letter = raw.letter === null ? null : isLetter(raw.letter) ? raw.letter : undefined;
  if (!date || letter === undefined) return null;
  const exercises: SheetSession["exercises"][number][] = [];
  for (const e of raw.exercises) {
    if (!isRecord(e) || !isName(e.name) || (e.exerciseId !== null && !isName(e.exerciseId)) || !Array.isArray(e.sets) || e.sets.length === 0) return null;
    const sets: SheetSession["exercises"][number]["sets"][number][] = [];
    // An answer from before the server sent `bases`, or one that does not line up with the sets, gives no basis.
    const bases: readonly unknown[] = Array.isArray(e.bases) && e.bases.length === e.sets.length ? e.bases : [];
    for (const [i, set] of e.sets.entries()) {
      const [text, reps]: readonly unknown[] = Array.isArray(set) && set.length === 2 ? set : [];
      const weight = typeof text === "string" && WEIGHT.test(text) ? Number(text) : 0;
      if (!(weight > 0 && Number.isFinite(weight) && isWhole(reps) && reps >= 0)) return null;
      sets.push(bases[i] === "combined" ? { weight, reps, basis: "combined" } : { weight, reps });
    }
    exercises.push({ exerciseId: e.exerciseId === null ? null : exerciseId(e.exerciseId), name: e.name, sets });
  }
  return { seq: raw.seq, date, letter, exercises };
};

/**
 * A GET /api/sessions/spreadsheet body, as the server sent it or as it was stored: null unless it is `{ sessions, truncated }`.
 * A session that does not read is left out, and the answer then counts as truncated, so Progress never calls it whole.
 */
export const parseSpreadsheet = (body: unknown): Spreadsheet | null => {
  if (!isRecord(body) || !Array.isArray(body.sessions) || typeof body.truncated !== "boolean") return null;
  const sessions = body.sessions.flatMap((raw: unknown) => readSheet(raw) ?? []);
  return { sessions, truncated: body.truncated || sessions.length < body.sessions.length };
};

/**
 * The engine's seed for `plan`: for each exercise the sheet names, the heaviest set of the latest session that has a set to
 * use, the higher `seq` winning a date tie. A set of a dumbbell move counts only when its weight is marked as both hands
 * together, since the sheet may hold one hand's weight. Rows with no exercise id are left out. An answer that stopped
 * short holds the oldest sessions, not the latest, so it seeds nothing.
 */
export const sheetSeed = ({ sessions, truncated }: Spreadsheet, plan: Plan): ReadonlyMap<ExerciseId, number> => {
  const seed = new Map<ExerciseId, number>();
  if (truncated) return seed;
  const dumbbell = new Set(plan.catalog.filter((e) => e.equipment === "dumbbell").map((e) => e.id));
  const oldestFirst = [...sessions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq));
  for (const { exercises } of oldestFirst) {
    const heaviest = new Map<ExerciseId, number>();
    for (const { exerciseId: id, sets } of exercises) {
      if (id === null) continue;
      const usable = sets.filter((s) => !dumbbell.has(id) || s.basis === "combined").map((s) => s.weight);
      if (usable.length > 0) heaviest.set(id, Math.max(heaviest.get(id) ?? 0, ...usable));
    }
    for (const [id, kg] of heaviest) seed.set(id, kg);
  }
  return seed;
};

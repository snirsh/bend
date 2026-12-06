import type { LoggedSession } from "../../src/engine/types.ts";

/** A set as GET /api/sessions sends it (server/history.ts). */
export type ServerSet = {
  readonly exerciseOrder: number;
  readonly exerciseId: string | null;
  readonly exerciseName: string;
  readonly setNo: number;
  /** Numeric text, as server/history.ts sends it. */
  readonly weight: string | null;
  readonly weightBasis: "per_hand" | "combined" | null;
  readonly reps: number | null;
  readonly rir: number | null;
  readonly done: boolean;
};

/** The sets a synced session is stored with: done, with its id as the name, and no weight basis. */
export const appSets = (s: LoggedSession): ServerSet[] =>
  s.exercises.flatMap((e, i) =>
    e.sets.map((set, j) => ({
      exerciseOrder: i + 1,
      exerciseId: e.exerciseId,
      exerciseName: e.exerciseId,
      setNo: j + 1,
      weightBasis: null,
      done: true,
      ...set,
      weight: String(set.weight),
    })),
  );

/** A synced session as GET /api/sessions sends it. */
export const synced = (seq: number, s: LoggedSession) => ({ seq, date: s.date, label: s.letter, letter: s.letter, source: "sync", tags: s.tags, sets: appSets(s) });

/** A spreadsheet set: done, with no RIR and no weight basis, unless `over` says otherwise. */
export const sheetSet = (
  exerciseOrder: number,
  exerciseId: string | null,
  setNo: number,
  weight: number | null,
  reps: number | null,
  over: Partial<ServerSet> = {},
): ServerSet => ({
  exerciseOrder,
  exerciseId,
  exerciseName: exerciseId ?? "Synthetic move",
  setNo,
  weight: weight === null ? null : String(weight),
  weightBasis: null,
  reps,
  rir: null,
  done: true,
  ...over,
});

/** A spreadsheet session as GET /api/sessions sends it. `label` is its letter when it is A, B or C. */
export const sheet = (seq: number, date: string, label: string, sets: readonly ServerSet[] | null) => ({
  seq,
  date,
  label,
  letter: ["A", "B", "C"].includes(label) ? label : null,
  source: "import_xlsx",
  tags: [],
  sets,
});

/** A GET /api/sessions reply. */
export const reply = (sessions: readonly { readonly seq: number }[], more = false) => ({ sessions, next: more ? (sessions.at(-1)?.seq ?? null) : null });

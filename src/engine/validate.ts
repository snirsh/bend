import { calendarDate } from "./dates.ts";
import { slots } from "./slots.ts";
import {
  exerciseId,
  type Block,
  type CalendarDate,
  type Category,
  type EquipmentKind,
  type Exercise,
  type ExerciseId,
  type LoggedSession,
  type LoggedSet,
  type Plan,
  type PlanDay,
  type SessionLetter,
} from "./types.ts";

const MAX_RIR = 10;

export const setProblem = ({ weight, reps, rir }: LoggedSet): string | null => {
  if (!Number.isFinite(weight) || weight <= 0) return `weight must be a finite number > 0 kg, got ${weight}`;
  if (!Number.isInteger(reps) || reps < 0) return `reps must be an integer >= 0, got ${reps}`;
  if (!Number.isInteger(rir) || rir < 0 || rir > MAX_RIR) return `RIR must be an integer 0-${MAX_RIR}, got ${rir}`;
  return null;
};

export const validateHistory = (history: readonly LoggedSession[]): void => {
  for (const { date, exercises } of history) {
    for (const { exerciseId, sets } of exercises) {
      const where = `session ${date}, exercise "${exerciseId}"`;
      if (sets.length === 0) throw new RangeError(`${where}: logged with zero sets`);
      for (const [i, set] of sets.entries()) {
        const problem = setProblem(set);
        if (problem) throw new RangeError(`${where}, set ${i + 1}: ${problem}`);
      }
    }
  }
};

/** Raw JSON that is not what it should be. `path` names the field, e.g. `days.B.blocks[2].exercise`; "" is the whole value. */
export class ParseError extends Error {
  override readonly name = "ParseError";
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(path ? `${path}: ${reason}` : reason);
  }
}

type Obj = Readonly<Record<string, unknown>>;

export const bad = (path: string, reason: string): never => {
  throw new ParseError(path, reason);
};

export const at = (path: string, key: string | number): string => (typeof key === "number" ? `${path}[${key}]` : path ? `${path}.${key}` : key);

/** An object with every `required` key, any of `optional`, and nothing else. */
export const object = (v: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Obj => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return bad(path, `must be an object with ${[...required, ...optional].join(", ")}`);
  for (const key of required) if (!Object.hasOwn(v, key)) bad(at(path, key), "missing");
  for (const key of Object.keys(v)) if (!required.includes(key) && !optional.includes(key)) bad(at(path, key), "unknown key");
  return v as Obj;
};

export const list = (v: unknown, path: string): readonly unknown[] => (Array.isArray(v) ? v : bad(path, "must be a list"));

/** Postgres text cannot hold U+0000, and a lone surrogate cannot reach it through JSON. */
export const unstorableText = (s: string): boolean => s.includes("\0") || /\p{Cs}/u.test(s);

export const text = (v: unknown, path: string): string => {
  if (typeof v !== "string" || v.trim() === "") return bad(path, `must be a non-empty string, got ${JSON.stringify(v)}`);
  return unstorableText(v) ? bad(path, "has a character the database cannot store") : v;
};

export const integer = (v: unknown, path: string, min: number, max = Number.MAX_SAFE_INTEGER): number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
    ? v
    : bad(path, `must be an integer ${max === Number.MAX_SAFE_INTEGER ? `>= ${min}` : `from ${min} to ${max}`}, got ${JSON.stringify(v)}`);

export const date = (v: unknown, path: string): CalendarDate => {
  try {
    if (typeof v === "string") return calendarDate(v);
  } catch {
    // Reported below with its path.
  }
  return bad(path, `must be a real YYYY-MM-DD date, got ${JSON.stringify(v)}`);
};

export const oneOf = <T extends string>(v: unknown, path: string, options: readonly T[]): T =>
  options.includes(v as T) ? (v as T) : bad(path, `must be one of ${options.join(", ")}, got ${JSON.stringify(v)}`);

/** Past these a plan is a typo, not a program: no exercise takes more than 20 sets or 100 reps a set. */
const MAX_SETS = 20;
const MAX_REPS = 100;
const EQUIPMENT: readonly EquipmentKind[] = ["barbell", "smith", "dumbbell", "cable", "machine"];
const CATEGORIES: readonly Category[] = ["compound", "isolation"];
const LETTERS: readonly SessionLetter[] = ["A", "B", "C"];

const exercise = (v: unknown, path: string): Exercise => {
  const o = object(v, path, ["id", "name", "equipment", "category", "repRange", "sets"]);
  const range = object(o.repRange, at(path, "repRange"), ["min", "max"]);
  const min = integer(range.min, at(at(path, "repRange"), "min"), 1, MAX_REPS);
  return {
    id: exerciseId(text(o.id, at(path, "id"))),
    name: text(o.name, at(path, "name")),
    equipment: oneOf(o.equipment, at(path, "equipment"), EQUIPMENT),
    category: oneOf(o.category, at(path, "category"), CATEGORIES),
    repRange: { min, max: integer(range.max, at(at(path, "repRange"), "max"), min, MAX_REPS) },
    sets: integer(o.sets, at(path, "sets"), 1, MAX_SETS),
  };
};

const catalogId = (v: unknown, path: string, ids: ReadonlySet<string>): ExerciseId =>
  typeof v === "string" && ids.has(v) ? exerciseId(v) : bad(path, `must be a catalog id, got ${JSON.stringify(v)}`);

const block = (v: unknown, path: string, ids: ReadonlySet<string>): Block => {
  const kind = oneOf(object(v, path, ["kind"], ["exercise", "exercises"]).kind, at(path, "kind"), ["straight", "superset"] as const);
  if (kind === "straight") return { kind, exercise: catalogId(object(v, path, ["kind", "exercise"]).exercise, at(path, "exercise"), ids) };
  const where = at(path, "exercises");
  const pair = list(object(v, path, ["kind", "exercises"]).exercises, where).map((id, i) => catalogId(id, at(where, i), ids));
  const [first, second] = pair;
  if (pair.length !== 2 || !first || !second) return bad(where, "must hold exactly two catalog ids");
  if (first === second) bad(where, "must name two different exercises");
  return { kind, exercises: [first, second] };
};

const day = (v: unknown, path: string, letter: SessionLetter, ids: ReadonlySet<string>): PlanDay => {
  const o = object(v, path, ["letter", "blocks"]);
  if (o.letter !== letter) bad(at(path, "letter"), `must be ${letter}, got ${JSON.stringify(o.letter)}`);
  const where = at(path, "blocks");
  const blocks = list(o.blocks, where).map((b, i) => block(b, at(where, i), ids));
  // The workout logs sets by exercise id, so an exercise in two blocks of one day would mix their sets.
  const seen = new Set<ExerciseId>();
  for (const [i, b] of blocks.entries()) {
    for (const id of b.kind === "superset" ? b.exercises : [b.exercise]) {
      if (seen.has(id)) bad(at(where, i), `repeats exercise "${id}" from earlier in the day`);
      seen.add(id);
    }
  }
  return { letter, blocks };
};

/** The engine `Plan` in `v`, built afresh, or a ParseError naming the first field that is wrong. */
export const readPlan = (v: unknown, path: string): Plan => {
  const o = object(v, path, ["catalog", "days", "bridgeSwaps"]);
  const catalog = list(o.catalog, at(path, "catalog")).map((e, i) => exercise(e, at(at(path, "catalog"), i)));
  const ids = new Set<string>();
  for (const [i, { id }] of catalog.entries()) {
    if (ids.has(id)) bad(at(at(at(path, "catalog"), i), "id"), `duplicate id ${JSON.stringify(id)}`);
    ids.add(id);
  }
  const days = object(o.days, at(path, "days"), LETTERS);
  const dayAt = (letter: SessionLetter) => day(days[letter], at(at(path, "days"), letter), letter, ids);
  const bridgeSwaps = list(o.bridgeSwaps, at(path, "bridgeSwaps")).map((s, i) => {
    const where = at(at(path, "bridgeSwaps"), i);
    const swap = object(s, where, ["from", "to"]);
    const from = catalogId(swap.from, at(where, "from"), ids);
    const to = catalogId(swap.to, at(where, "to"), ids);
    if (from === to) bad(where, "from and to must differ");
    return { from, to };
  });
  const plan: Plan = { catalog, days: { A: dayAt("A"), B: dayAt("B"), C: dayAt("C") }, bridgeSwaps };
  // Two swaps to one exercise would prescribe it twice in a bridge, and the workout logs sets by exercise id.
  for (const letter of LETTERS) {
    const seen = new Set<ExerciseId>();
    for (const { exerciseId: id } of slots(plan.days[letter], "bridge", plan)) {
      if (seen.has(id)) bad(at(at(path, "days"), letter), `prescribes exercise "${id}" twice in a bridge`);
      seen.add(id);
    }
  }
  return plan;
};

export type ParsedPlan = { readonly ok: true; readonly plan: Plan } | { readonly ok: false; readonly error: string };

/** The single plan validator: a strict structural parse of the engine `Plan`. */
export const parsePlan = (value: unknown): ParsedPlan => {
  try {
    return { ok: true, plan: readPlan(value, "") };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.message };
    throw e;
  }
};

import { bad, integer, object, ParseError, readPlan, text } from "../engine/validate.ts";
import { readTrainingDays, type PerWeek, type RevisionPlan } from "../plan/revision.ts";
import { DEFAULT_WEEK, type WeekSettings } from "../plan/week.ts";
import { BETWEEN_WORKOUTS, type Screen } from "./auto-update.ts";
import { isRecord } from "./reads.ts";

/**
 * The trainer's active plan revision, as much of it as the app runs on: the engine plan and the week settings. The device
 * stores it in this shape and reads it back with `parseActivePlan`, the same parse the feed gets.
 */
export type ActivePlan = {
  readonly id: string;
  readonly trainingDays: WeekSettings["trainingDays"];
  readonly slotsPerWeek: PerWeek;
  readonly plan: RevisionPlan;
};

const readActivePlan = (v: unknown): ActivePlan => {
  if (!isRecord(v)) return bad("", "must be an object");
  const { minSessionsPerWeek, ...engine } = object(v.plan, "plan", ["catalog", "days", "bridgeSwaps"], ["minSessionsPerWeek"]);
  return {
    id: text(v.id, "id"),
    trainingDays: readTrainingDays(v.trainingDays, "trainingDays"),
    slotsPerWeek: integer(v.slotsPerWeek, "slotsPerWeek", 1, 5) as PerWeek,
    plan: {
      ...readPlan(engine, "plan"),
      ...(minSessionsPerWeek === undefined ? {} : { minSessionsPerWeek: integer(minSessionsPerWeek, "plan.minSessionsPerWeek", 1, 5) as PerWeek }),
    },
  };
};

/** The revision in `v` with its plan checked by the engine's validator, or null when any part of it is malformed. */
export const parseActivePlan = (v: unknown): ActivePlan | null => {
  try {
    return readActivePlan(v);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    console.warn(`bend: ignoring a trainer plan that does not parse: ${e.message}`);
    return null;
  }
};

/**
 * The feed's `activePlan`: the trainer's plan, or null when the trainer has none. Undefined when the body does not say, or
 * says it with a plan that does not parse, so the plan on the device stays.
 */
export const parseFeedActivePlan = (body: unknown): ActivePlan | null | undefined => {
  if (!isRecord(body) || !Object.hasOwn(body, "activePlan")) return undefined;
  return body.activePlan === null ? null : (parseActivePlan(body.activePlan) ?? undefined);
};

/**
 * What the device stores: the last successful feed read's answer. The server decides the active plan, so every successful
 * read replaces it, and a tab with an older answer is put right by its own next read.
 */
export type StoredPlan = { readonly kind: "plan"; readonly plan: ActivePlan } | { readonly kind: "none" };

/** The plan in a stored record, or null for none or no record. Throws for a record that does not parse: it is not none. */
export const storedPlan = (v: unknown): ActivePlan | null => {
  if (v === undefined || (isRecord(v) && v.kind === "none")) return null;
  const plan = isRecord(v) && v.kind === "plan" ? parseActivePlan(v.plan) : null;
  if (!plan) throw new Error("the stored trainer plan does not parse");
  return plan;
};

/** The last feed answer this tab read, and its write: true once stored, false when it failed. Replaced on every read. */
export type LastAnswer = { readonly plan: ActivePlan | null; readonly written: Promise<boolean> };

/**
 * The plan a new workout starts on. It waits for the last answer's write, then reads what is stored: that answer, or a later
 * one another tab wrote. It is the last answer itself when the write or the read failed, or when a newer answer landed
 * while the store was read.
 */
export const planToStart = async (last: () => LastAnswer, read: () => Promise<ActivePlan | null>): Promise<ActivePlan | null> => {
  const before = last();
  if (!(await before.written)) return last().plan;
  let stored: ActivePlan | null;
  try {
    stored = await read();
  } catch {
    return last().plan;
  }
  return last() === before ? stored : last().plan;
};

/**
 * Whether `screen` shows `latest`, the last plan a feed read gave, in place of `shown`. Like a new build (auto-update.ts),
 * it shows at once between workouts and waits through a workout and its finished screen, so a workout never swaps its
 * moves. A revision is never edited, so the same id is the same plan.
 */
export const showsLatest = (shown: ActivePlan | null, latest: ActivePlan | null, screen: Screen): boolean => BETWEEN_WORKOUTS.has(screen) && shown?.id !== latest?.id;

/** The week the plan sets. A plan with no minimum keeps the default one. */
export const weekOf = (active: ActivePlan | null): WeekSettings =>
  active
    ? { trainingDays: active.trainingDays, slotsPerWeek: active.slotsPerWeek, minSessionsPerWeek: active.plan.minSessionsPerWeek ?? DEFAULT_WEEK.minSessionsPerWeek }
    : DEFAULT_WEEK;

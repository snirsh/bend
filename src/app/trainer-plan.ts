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
 * What the feed's answer changes on `screen`, or null for nothing. Like a new build (auto-update.ts), it lands at once
 * between workouts and waits through a workout and its finished screen, so a workout never swaps its moves. It also
 * lands when it is already shown but `stored`, the id IndexedDB holds, differs: the last write failed. A revision is
 * never edited, so the same id is the same plan.
 */
export const planUpdate = (
  shown: ActivePlan | null,
  stored: string | null,
  answer: ActivePlan | null | undefined,
  screen: Screen,
): { readonly plan: ActivePlan | null } | null => {
  if (answer === undefined || !BETWEEN_WORKOUTS.has(screen)) return null;
  const id = answer?.id ?? null;
  return id === (shown?.id ?? null) && id === stored ? null : { plan: answer };
};

/** The week the plan sets. A plan with no minimum keeps the default one. */
export const weekOf = (active: ActivePlan | null): WeekSettings =>
  active
    ? { trainingDays: active.trainingDays, slotsPerWeek: active.slotsPerWeek, minSessionsPerWeek: active.plan.minSessionsPerWeek ?? DEFAULT_WEEK.minSessionsPerWeek }
    : DEFAULT_WEEK;

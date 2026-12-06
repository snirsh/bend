import { slots } from "../engine/slots.ts";
import type { CalendarDate, Plan } from "../engine/types.ts";
import { at, bad, date, integer, list, object, ParseError, readPlan, text } from "../engine/validate.ts";
import { weekStart, type TrainingDay } from "./week.ts";

/** plan_revisions.slots_per_week and the plan's minSessionsPerWeek: 1 to 5. */
export type PerWeek = 1 | 2 | 3 | 4 | 5;

/** What plan_revisions.plan holds: the engine plan, and optionally a minimum number of sessions a week. */
export type RevisionPlan = Plan & { readonly minSessionsPerWeek?: PerWeek };

/**
 * A plan revision the trainer proposes. The week settings are required rather than left to the column defaults: a
 * proposal that fell back to them would reset Snir's training days.
 */
export type Proposal = {
  readonly trainingDays: readonly TrainingDay[];
  readonly slotsPerWeek: PerWeek;
  readonly rationale: string;
  readonly plan: RevisionPlan;
  readonly effectiveWeek?: CalendarDate;
};

export type ParsedProposal = { readonly ok: true; readonly proposal: Proposal } | { readonly ok: false; readonly error: string };

/** plan_revisions.training_days: Sunday (0) to Thursday (4), at least one, none twice. */
export const readTrainingDays = (v: unknown, path: string): [TrainingDay, ...TrainingDay[]] => {
  const days = list(v, path).map((d, i) => integer(d, at(path, i), 0, 4) as TrainingDay);
  const [first, ...rest] = days;
  if (first === undefined) return bad(path, "must name at least one day");
  if (new Set(days).size < days.length) bad(path, "must not repeat a day");
  return [first, ...rest];
};

const readProposal = (v: unknown): Proposal => {
  const o = object(v, "", ["rationale", "plan", "trainingDays", "slotsPerWeek"], ["effectiveWeek"]);
  const { minSessionsPerWeek, ...engine } = object(o.plan, "plan", ["catalog", "days", "bridgeSwaps"], ["minSessionsPerWeek"]);
  const trainingDays = readTrainingDays(o.trainingDays, "trainingDays");
  const effectiveWeek = o.effectiveWeek === undefined ? undefined : date(o.effectiveWeek, "effectiveWeek");
  if (effectiveWeek && weekStart(effectiveWeek) !== effectiveWeek) bad("effectiveWeek", `must be a Sunday, got ${effectiveWeek}`);
  const plan = readPlan(engine, "plan");
  // The shipped plan may leave a day empty while it is being written; a plan Snir is asked to adopt may not.
  for (const [letter, day] of Object.entries(plan.days)) {
    const blocks = at(at("plan.days", letter), "blocks");
    if (day.blocks.length === 0) bad(blocks, "must hold at least one block");
    if (slots(day, "bridge", plan).length === 0) bad(blocks, "must keep at least one exercise in a bridge");
  }
  return {
    rationale: text(o.rationale, "rationale"),
    plan: {
      ...plan,
      ...(minSessionsPerWeek === undefined ? {} : { minSessionsPerWeek: integer(minSessionsPerWeek, "plan.minSessionsPerWeek", 1, 5) as PerWeek }),
    },
    trainingDays,
    slotsPerWeek: integer(o.slotsPerWeek, "slotsPerWeek", 1, 5) as PerWeek,
    ...(effectiveWeek ? { effectiveWeek } : {}),
  };
};

/** The trainer's proposal input, checked with the engine's plan validator. Unknown keys are refused at every level. */
export const parseProposal = (value: unknown): ParsedProposal => {
  try {
    return { ok: true, proposal: readProposal(value) };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.message };
    throw e;
  }
};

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
  /** ISO timestamp. With the id, it orders revisions as the server does (server/trainer.ts LATEST_ACTIVE). */
  readonly createdAt: string;
  readonly trainingDays: WeekSettings["trainingDays"];
  readonly slotsPerWeek: PerWeek;
  readonly plan: RevisionPlan;
};

/** In one format, so two of them compare as strings. */
const timestamp = (v: unknown, path: string): string => {
  const ms = Date.parse(text(v, path));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : bad(path, "must be an ISO timestamp");
};

const readActivePlan = (v: unknown): ActivePlan => {
  if (!isRecord(v)) return bad("", "must be an object");
  const { minSessionsPerWeek, ...engine } = object(v.plan, "plan", ["catalog", "days", "bridgeSwaps"], ["minSessionsPerWeek"]);
  return {
    id: text(v.id, "id"),
    createdAt: timestamp(v.createdAt, "createdAt"),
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

type RevisionKey = Pick<ActivePlan, "id" | "createdAt">;

const newer = (a: RevisionKey, b: RevisionKey): boolean => a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);

/** What the device stores: the newest plan a feed read gave, or none, after the newest revision a read withdrew. */
export type StoredPlan = { readonly kind: "plan"; readonly plan: ActivePlan } | { readonly kind: "none"; readonly after: RevisionKey | null };

/** A stored record as it was written, or null for none at all or one that does not parse. */
export const parseStoredPlan = (v: unknown): StoredPlan | null => {
  if (!isRecord(v)) return null;
  if (v.kind === "plan") {
    const plan = parseActivePlan(v.plan);
    return plan && { kind: "plan", plan };
  }
  if (v.kind !== "none") return null;
  if (v.after === null) return { kind: "none", after: null };
  if (!isRecord(v.after) || typeof v.after.id !== "string" || typeof v.after.createdAt !== "string") return null;
  const ms = Date.parse(v.after.createdAt);
  return Number.isFinite(ms) ? { kind: "none", after: { id: v.after.id, createdAt: new Date(ms).toISOString() } } : null;
};

export const planOf = (stored: StoredPlan | null): ActivePlan | null => (stored?.kind === "plan" ? stored.plan : null);

/**
 * What to store once a successful feed read says `answer`, given what is stored, or null to keep it. A plan replaces only an
 * older revision, so a tab with an older answer cannot undo a newer one. No plan withdraws whatever plan is stored, and
 * after that only a newer revision is stored again.
 */
export const nextStored = (stored: StoredPlan | null, answer: ActivePlan | null): StoredPlan | null => {
  if (answer === null) {
    if (stored?.kind === "plan") return { kind: "none", after: { id: stored.plan.id, createdAt: stored.plan.createdAt } };
    return stored ? null : { kind: "none", after: null };
  }
  if (stored?.kind === "plan") return newer(answer, stored.plan) ? { kind: "plan", plan: answer } : null;
  if (stored?.kind === "none" && stored.after && !newer(answer, stored.after)) return null;
  return { kind: "plan", plan: answer };
};

/**
 * Whether `screen` shows `latest`, the newest plan the device knows, in place of `shown`. Like a new build (auto-update.ts),
 * it shows at once between workouts and waits through a workout and its finished screen, so a workout never swaps its
 * moves. A revision is never edited, so the same id is the same plan.
 */
export const showsLatest = (shown: ActivePlan | null, latest: ActivePlan | null, screen: Screen): boolean => BETWEEN_WORKOUTS.has(screen) && shown?.id !== latest?.id;

/** The week the plan sets. A plan with no minimum keeps the default one. */
export const weekOf = (active: ActivePlan | null): WeekSettings =>
  active
    ? { trainingDays: active.trainingDays, slotsPerWeek: active.slotsPerWeek, minSessionsPerWeek: active.plan.minSessionsPerWeek ?? DEFAULT_WEEK.minSessionsPerWeek }
    : DEFAULT_WEEK;

import type { LoggedSet } from "../engine/types.ts";
import { readPlan, setProblem } from "../engine/validate.ts";
import { isRecord } from "./reads.ts";
import type { InProgress, SetSlot } from "./workout.ts";

// Reads a stored workout in progress: the boundary where a record from an older or newer app, or a damaged one, comes in.

const ROUGH_NIGHT = "rough-night";

/** The saved workout record is from a newer app or is damaged. It stays stored as it is, so no logged set is lost. */
export class UnreadableWorkout extends Error {
  override readonly name = "UnreadableWorkout";
}

const isSlot = (v: unknown): v is SetSlot => isRecord(v) && typeof v.exerciseId === "string" && Number.isInteger(v.setIndex) && Number.isInteger(v.block);
const isSet = (v: unknown): v is LoggedSet => isRecord(v) && setProblem(v as LoggedSet) === null;
const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
/** The fields a stored session and the set card take from a prescribed move. */
const isPrescribed = (v: unknown): boolean =>
  isRecord(v) &&
  typeof v.exerciseId === "string" &&
  typeof v.name === "string" &&
  isCount(v.targetSets) &&
  isCount(v.targetReps) &&
  (v.weight === null || typeof v.weight === "number") &&
  isRecord(v.repRange) &&
  isCount(v.repRange.min) &&
  isCount(v.repRange.max);
const isDropped = (v: unknown): boolean =>
  isRecord(v) && typeof v.exerciseId === "string" && (v.kind === "skipped" || (v.kind === "swapped" && typeof v.to === "string"));

/**
 * The workout in progress in a stored record, or null when none is stored. A version 1 record, saved before moves could be
 * skipped or swapped, reads as version 2 with nothing dropped, keeping its sets, plan and tags. Throws UnreadableWorkout for
 * any other version or a record whose sets cannot be read, and the record stays stored.
 */
export const readInProgress = (v: unknown): InProgress | null => {
  if (v === undefined || v === null) return null;
  const damaged = new UnreadableWorkout("The saved workout is damaged and cannot be resumed. It is kept on this device as it was.");
  if (!isRecord(v)) throw damaged;
  const { version } = v;
  if (version !== 1 && version !== 2)
    throw new UnreadableWorkout(`The saved workout has save version ${String(version)}, and this app reads 1 and 2. Update the app to resume it.`);
  const { prescription: p, order, logged, tags, dropped } = v;
  const exercises: unknown[] = isRecord(p) && Array.isArray(p.exercises) ? p.exercises : [];
  const ids = new Set(exercises.map((e) => (isRecord(e) ? e.exerciseId : undefined)));
  if (
    !isRecord(p) ||
    typeof p.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(p.date) ||
    !["A", "B", "C"].includes(p.letter as string) ||
    !["normal", "deload", "bridge"].includes(p.mode as string) ||
    !Array.isArray(p.exercises) ||
    !exercises.every(isPrescribed) ||
    !Array.isArray(order) ||
    !order.every((o) => isSlot(o) && ids.has(o.exerciseId)) ||
    !Array.isArray(logged) ||
    !logged.every(isSet) ||
    logged.length > order.length ||
    !Array.isArray(tags) ||
    !tags.every((t) => t === ROUGH_NIGHT) ||
    (version === 2 && !(Array.isArray(dropped) && dropped.every(isDropped)))
  ) {
    throw damaged;
  }
  // A workout saved before workouts kept their plan has none, and runs on the app's own plan (useSession).
  let plan;
  try {
    // A trainer plan's snapshot also holds its week minimum (trainer-plan.ts), which the workout does not read.
    const { minSessionsPerWeek: _, ...engine } = isRecord(v.plan) ? v.plan : {};
    plan = v.plan === undefined ? undefined : readPlan(isRecord(v.plan) ? engine : v.plan, "plan");
  } catch {
    throw damaged;
  }
  // Checked above as far as a stored session, the set card and the day list read it.
  const workout = { ...(v as unknown as InProgress), ...(plan ? { plan } : {}) };
  const { startedAt } = workout;
  if (typeof startedAt !== "number" || startedAt <= 0 || !Number.isFinite(new Date(startedAt).getTime())) delete workout.startedAt;
  return version === 1 ? { ...workout, version: 2, dropped: [] } : workout;
};

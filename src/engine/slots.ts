import type { Mode, Plan, PlanDay, PrescribedExercise } from "./types.ts";

export type Slot = Pick<PrescribedExercise, "exerciseId" | "substitutedFrom">;

/** The exercises a day prescribes in `mode`. In a bridge, a swap whose target is already on the day is dropped. */
export const slots = (day: PlanDay, mode: Mode, plan: Plan): Slot[] => {
  const ids = day.blocks.flatMap((b) => (b.kind === "superset" ? [...b.exercises] : [b.exercise]));
  if (mode !== "bridge") return ids.map((exerciseId) => ({ exerciseId }));
  const onDay = new Set(ids);
  return ids.flatMap((id): Slot[] => {
    const swap = plan.bridgeSwaps.find((s) => s.from === id);
    if (!swap) return [{ exerciseId: id }];
    return onDay.has(swap.to) ? [] : [{ exerciseId: swap.to, substitutedFrom: id }];
  });
};

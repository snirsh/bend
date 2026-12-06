import type { RepRange } from "../../engine/types.ts";
import type { PreviewExercise } from "../preview.ts";
import { plural } from "./format.ts";

const reps = ({ min, max }: RepRange): string => (min === max ? `${min}` : `${min}–${max}`);

/** "3 × 8–10" on screen, "3 sets of 8 to 10 reps" to a screen reader. */
export const Dose = ({ exercise: { sets, repRange } }: { exercise: PreviewExercise }) => (
  <span className="last">
    <span aria-hidden="true">
      {sets} × {reps(repRange)}
    </span>
    <span className="sr">
      {plural(sets, "set")} of {repRange.min === repRange.max ? repRange.min : `${repRange.min} to ${repRange.max}`} reps
    </span>
  </span>
);

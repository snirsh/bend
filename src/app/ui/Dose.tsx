import type { PrescribedExercise, RepRange } from "../../engine/types.ts";
import type { PreviewExercise } from "../preview.ts";
import { kg, plural } from "./format.ts";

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

/** "24 kg × 8 × 3" on screen, "3 sets of 8 reps at 24 kg" to a screen reader. With no weight yet, the lifter picks one. */
export const Target = ({ dose: { weight, targetReps, targetSets, targetRpe } }: { dose: PrescribedExercise }) => (
  <span className="last">
    <span aria-hidden="true">
      {weight === null ? `${targetReps}\u00a0×\u00a0${targetSets} · pick a\u00a0weight` : `${kg(weight)}\u00a0kg\u00a0×\u00a0${targetReps}\u00a0×\u00a0${targetSets}`}
      {targetRpe === undefined ? "" : ` · RPE\u00a0${targetRpe}`}
    </span>
    <span className="sr">
      {plural(targetSets, "set")} of {plural(targetReps, "rep")}
      {weight === null ? ", weight to pick" : ` at ${kg(weight)} kg`}
      {targetRpe === undefined ? "" : `, RPE ${targetRpe}`}
    </span>
  </span>
);

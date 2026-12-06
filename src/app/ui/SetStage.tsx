import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useId, useRef, useState } from "react";
import { INCREMENTS_KG } from "../../engine/config.ts";
import type { LoggedSet, Mode, Plan } from "../../engine/types.ts";
import { movementCues } from "../cues.ts";
import { MAX_LOGGED_RIR, type UpNext } from "../workout.ts";
import { CueDetail, Cues } from "./Cues.tsx";

/** RIR choices 0 up to the top one, which reads "5+" and logs 5. */
const RIR = Array.from({ length: MAX_LOGGED_RIR + 1 }, (_, i) => String(i));
const TOP = String(MAX_LOGGED_RIR);

const formatKg = (kg: number) => String(Math.round(kg * 100) / 100);

type Props = {
  readonly next: UpNext;
  /** The plan the workout runs on: its catalog sets the weight steps. */
  readonly plan: Plan;
  readonly label: string;
  readonly mode: Mode;
  readonly onLog: (set: LoggedSet) => void;
  /** True while the last change is being written; the set is not logged until that commits. */
  readonly saving: boolean;
};

/** The set being logged: big weight and reps fields, RIR, and the Log set button. Remount per set. */
export const SetStage = ({ next, plan, label, mode, onLog, saving }: Props) => {
  const [weight, setWeight] = useState<number | null>(next.weight);
  const typed = useRef<number | null>(null);
  const [reps, setReps] = useState<number | null>(next.reps);
  const [rir, setRir] = useState<string | null>(next.last ? String(Math.min(next.last.rir, MAX_LOGGED_RIR)) : null);
  const ids = { weight: useId(), reps: useId(), rir: useId(), hint: useId() };
  const exercise = plan.catalog.find((e) => e.id === next.exercise.exerciseId);
  const increment = exercise ? INCREMENTS_KG[exercise.equipment] : 2.5;
  const { last } = next;
  const missing = weight === null ? "a weight" : reps === null ? "reps" : rir === null ? "RIR" : null;
  const cue = movementCues.get(next.exercise.exerciseId);
  const detail = useRef<HTMLDialogElement>(null);
  const lastLine = <div className="last">{last ? `last ${formatKg(last.weight)} × ${last.reps}` : "first time"}</div>;
  const name = cue ? (
    <button
      className="ex-name"
      type="button"
      aria-haspopup="dialog"
      disabled={saving}
      onClick={(e) => {
        // Safari leaves a tapped button unfocused. Focused before opening, the name is where the dialog returns focus on every close.
        e.currentTarget.focus();
        detail.current?.showModal();
      }}
    >
      {label}
    </button>
  ) : (
    label
  );

  const submit = () => {
    if (weight === null || reps === null || rir === null) return;
    onLog({ weight, reps, rir: Number(rir) });
  };

  return (
    <section className="card set-card" aria-labelledby={`${ids.weight}-title`}>
      <div className="now-head">
        <span className="card-head">
          <span className="dot" aria-hidden="true" />
          Up next
        </span>
        {mode !== "normal" && (
          <span className="mode-badge">
            {mode}
            {next.exercise.targetRpe !== undefined && ` · RPE ${next.exercise.targetRpe}`}
          </span>
        )}
      </div>
      <div className="now-title">
        <h2 id={`${ids.weight}-title`}>
          {name} · set {next.slot.setIndex + 1} of {next.exercise.targetSets}
        </h2>
        {!cue && lastLine}
      </div>
      {cue && <Cues cue={cue}>{lastLine}</Cues>}
      <form
        className="stage"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="big-meta">
          <label className="big-lab" htmlFor={ids.weight}>
            Weight
          </label>
          <span className="last">{weight === null ? "pick a starting weight" : `kg · ±${formatKg(increment)}`}</span>
        </div>
        <NumberInput
          value={weight}
          onValueChange={(value, details) => {
            // The steppers move by the equipment increment, but a typed weight is what was lifted:
            // keep it instead of the grid value UI SDK snaps it to on commit.
            if (details.reason === "input-change") typed.current = value;
            else if (details.reason === "input-commit" && typed.current !== null && value !== null) {
              details.cancel();
              setWeight(typed.current);
              typed.current = null;
              return;
            } else typed.current = null;
            setWeight(value);
          }}
          min={increment}
          max={500}
          step={increment}
          largeStep={increment * 4}
        >
          <NumberInputGroup className="big-field" data-primary="">
            <NumberInputDecrement className="step" aria-label="Decrease weight">
              −
            </NumberInputDecrement>
            <NumberInputControl id={ids.weight} className="big-num" inputMode="decimal" placeholder="kg" autoFocus={next.weight === null} enterKeyHint="next" />
            <NumberInputIncrement className="step" aria-label="Increase weight">
              +
            </NumberInputIncrement>
          </NumberInputGroup>
        </NumberInput>

        <div className="big-meta">
          <label className="big-lab" htmlFor={ids.reps}>
            Reps
          </label>
          <span className="last">
            {last ? `last ${last.reps}${last.reps === next.exercise.targetReps ? "" : ` · target ${next.exercise.targetReps}`}` : `target ${next.exercise.targetReps}`}
          </span>
        </div>
        <NumberInput value={reps} onValueChange={setReps} min={0} max={100} step={1}>
          <NumberInputGroup className="big-field">
            <NumberInputDecrement className="step" aria-label="Decrease reps">
              −
            </NumberInputDecrement>
            <NumberInputControl id={ids.reps} className="big-num" inputMode="numeric" enterKeyHint="done" />
            <NumberInputIncrement className="step" aria-label="Increase reps">
              +
            </NumberInputIncrement>
          </NumberInputGroup>
        </NumberInput>

        <div className="big-meta">
          <span className="big-lab" id={ids.rir}>
            RIR
          </span>
          <span className="last">{last ? `last ${last.rir}` : "reps in reserve"}</span>
        </div>
        <SegmentedControl className="rir-seg" value={rir} onValueChange={setRir} aria-labelledby={ids.rir}>
          {RIR.map((v) => (
            <SegmentedControlItem key={v} value={v} aria-label={v === TOP ? `${v} or more` : v}>
              {v === TOP ? `${v}+` : v}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <button
          className="btn btn-primary"
          type="submit"
          // The second click of a fast double tap lands on the next set's fresh button: ignore it.
          onClick={(e) => e.detail > 1 && e.preventDefault()}
          disabled={missing !== null || saving}
          aria-describedby={missing ? ids.hint : undefined}
        >
          {saving ? "Saving…" : "Log set"}
        </button>
        {missing && (
          <p className="log-hint" id={ids.hint}>
            Pick {missing} to log this set.
          </p>
        )}
      </form>
      {cue && <CueDetail cue={cue} name={next.exercise.name} equipment={exercise?.equipment} repRange={next.exercise.repRange} dialog={detail} />}
    </section>
  );
};

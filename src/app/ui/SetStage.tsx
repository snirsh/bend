import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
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
};

/** The set being logged: big weight and reps fields, RIR, and the Log set button. Remount per set. */
export const SetStage = ({ next, plan, label, mode, onLog }: Props) => {
  const [values, setValues] = useState<SetValues>({ weight: next.weight, reps: next.reps, rir: next.last ? String(Math.min(next.last.rir, MAX_LOGGED_RIR)) : null });
  const { weight, reps, rir } = values;
  const ids = { title: useId(), hint: useId() };
  const exercise = plan.catalog.find((e) => e.id === next.exercise.exerciseId);
  const increment = exercise ? INCREMENTS_KG[exercise.equipment] : 2.5;
  const { last } = next;
  const missing = weight === null ? "a weight" : reps === null ? "reps" : rir === null ? "RIR" : null;
  const cue = movementCues.get(next.exercise.exerciseId);
  const [expanded, setExpanded] = useState(false);
  const detail = useRef<HTMLDialogElement>(null);
  const lastLine = <div className="last">{last ? `last ${formatKg(last.weight)} × ${last.reps}` : "first time"}</div>;
  const name = cue ? (
    <button
      className="ex-name"
      type="button"
      aria-haspopup="dialog"
      onClick={(e) => {
        // Safari leaves a tapped button unfocused. Focused before opening, the name is where the dialog returns focus on every close.
        e.currentTarget.focus();
        setExpanded(true);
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
    <section className="card set-card" aria-labelledby={ids.title}>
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
        <h2 id={ids.title}>
          {name} · set {next.slot.setIndex + 1} of {next.planned}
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
        <SetFields
          values={values}
          onChange={setValues}
          increment={increment}
          autoFocus={next.weight === null}
          hints={{
            weight: weight === null ? "pick a starting weight" : `kg · ±${formatKg(increment)}`,
            reps: last
              ? `last ${last.reps}${last.reps === next.exercise.targetReps ? "" : ` · target ${next.exercise.targetReps}`}`
              : `target ${next.exercise.targetReps}`,
            rir: last ? `last ${last.rir}` : "reps in reserve",
          }}
        />

        <button
          className="btn btn-primary"
          type="submit"
          // The second click of a fast double tap lands on the next set's fresh button: ignore it.
          onClick={(e) => e.detail > 1 && e.preventDefault()}
          disabled={missing !== null}
          aria-describedby={missing ? ids.hint : undefined}
        >
          Log set
        </button>
        {missing && (
          <p className="log-hint" id={ids.hint}>
            Pick {missing} to log this set.
          </p>
        )}
      </form>
      {cue && (
        <CueDetail
          onClose={() => setExpanded(false)}
          move={expanded ? next.exercise.exerciseId : undefined}
          cue={cue}
          name={next.exercise.name}
          equipment={exercise?.equipment}
          repRange={next.exercise.repRange}
          dialog={detail}
        />
      )}
    </section>
  );
};

/** A set's weight, reps and RIR as the lifter enters them; RIR is the choice's text until the set is logged. */
export type SetValues = { readonly weight: number | null; readonly reps: number | null; readonly rir: string | null };

type FieldsProps = {
  readonly values: SetValues;
  readonly onChange: Dispatch<SetStateAction<SetValues>>;
  /** The weight steppers' step: the move's equipment increment. */
  readonly increment: number;
  /** The line beside each label. */
  readonly hints: { readonly weight: string; readonly reps: string; readonly rir: string };
  readonly autoFocus?: boolean;
};

/** Big weight and reps fields with steppers, and the RIR choices, each under its label. The set card and Edit last set share them. */
export const SetFields = ({ values, onChange, increment, hints, autoFocus = false }: FieldsProps) => {
  const typed = useRef<number | null>(null);
  const ids = { weight: useId(), reps: useId(), rir: useId() };
  const set = (patch: Partial<SetValues>) => onChange((now) => ({ ...now, ...patch }));
  return (
    <>
      <div className="big-meta">
        <label className="big-lab" htmlFor={ids.weight}>
          Weight
        </label>
        <span className="last">{hints.weight}</span>
      </div>
      <NumberInput
        value={values.weight}
        onValueChange={(value, details) => {
          // The steppers move by the equipment increment, but a typed weight is what was lifted:
          // keep it instead of the grid value UI SDK snaps it to on commit.
          if (details.reason === "input-change") typed.current = value;
          else if (details.reason === "input-commit" && typed.current !== null && value !== null) {
            details.cancel();
            set({ weight: typed.current });
            typed.current = null;
            return;
          } else typed.current = null;
          set({ weight: value });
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
          <NumberInputControl id={ids.weight} className="big-num" inputMode="decimal" placeholder="kg" autoFocus={autoFocus} enterKeyHint="next" />
          <NumberInputIncrement className="step" aria-label="Increase weight">
            +
          </NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>

      <div className="big-meta">
        <label className="big-lab" htmlFor={ids.reps}>
          Reps
        </label>
        <span className="last">{hints.reps}</span>
      </div>
      <NumberInput value={values.reps} onValueChange={(reps) => set({ reps })} min={0} max={100} step={1}>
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
        <span className="last">{hints.rir}</span>
      </div>
      <SegmentedControl className="rir-seg" value={values.rir} onValueChange={(rir) => set({ rir })} aria-labelledby={ids.rir}>
        {RIR.map((v) => (
          <SegmentedControlItem key={v} value={v} aria-label={v === TOP ? `${v} or more` : v}>
            {v === TOP ? `${v}+` : v}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </>
  );
};

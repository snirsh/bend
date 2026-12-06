import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { INCREMENTS_KG } from "../../engine/config.ts";
import { prescribeExercise } from "../../engine/prescribe-exercise.ts";
import type { ExerciseId, LoggedSession, Plan, PrescribedExercise } from "../../engine/types.ts";
import { addSet, editLast, hasAddedToDo, isStarted, lastLogged, move, putBack, removeAddedSet, reorderable, skip, swap, undoLast } from "../workout-edit.ts";
import { dayMoves, MAX_LOGGED_RIR, type InProgress } from "../workout.ts";
import { SWAP } from "./App.tsx";
import { Target } from "./Dose.tsx";
import { kg } from "./format.ts";

type Change = (w: InProgress) => InProgress;

type Props = {
  readonly workout: InProgress;
  /** The history the workout started from: a move swapped in is prescribed from it. */
  readonly history: readonly LoggedSession[];
  /** The plan the workout runs on: its catalog lists the moves to swap in and sets the weight steps. */
  readonly plan: Plan;
  /** The move whose "more" button opened the sheet. */
  readonly move: ExerciseId;
  /** Shows the change at once and saves it in the background, as Log set does. */
  readonly onChange: (change: Change) => boolean;
  /** Called once the sheet has closed, with what its change did for a screen reader to say, or "" for none. */
  readonly onClose: (done: string) => void;
};

type View = "actions" | "edit" | "swap" | "reorder";

const RIR = Array.from({ length: MAX_LOGGED_RIR + 1 }, (_, i) => String(i));

/** The workout's "more" sheet for one move: undo or edit its last set, add a set, skip, swap, and reorder the moves not started. Loaded on first open. */
export const WorkoutSheet = ({ workout, history, plan, move: id, onChange, onClose }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const focus = useRef(id);
  const title = useId();
  const [view, setView] = useState<View>("actions");
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef<View | null>(null);
  const done = useRef("");
  // How many changes were refused: each one shows the alert anew, so it is said again.
  const [refused, setRefused] = useState(0);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  // A new view starts at its first control, so a keyboard or screen reader user lands in it. Back to the actions, focus is
  // on the button that opened the view. Either way the controls under the finger changed.
  useLayoutEffect(() => {
    dispatchEvent(new Event(SWAP));
    const back = view === "actions" && previous.current ? content.current?.querySelector<HTMLElement>(`[data-view="${previous.current}"]`) : null;
    (back ?? content.current?.querySelector<HTMLElement>("input") ?? content.current?.querySelector<HTMLElement>("button:not([aria-disabled])"))?.focus();
    previous.current = view;
  }, [view]);
  const close = () => dialog.current?.close();
  /** Makes the change, or, refused while the session is being saved, keeps the sheet open and says it was not made. */
  const attempt = (change: Change): boolean => {
    if (onChange(change)) return true;
    setRefused((n) => n + 1);
    return false;
  };
  /** Makes the change, closes the sheet, and has `said` read out. */
  const apply = (change: Change, said: string) => {
    if (!attempt(change)) return;
    done.current = said;
    close();
  };
  const row = dayMoves(workout).find((m) => m.exercise.exerciseId === id);
  const name = row?.exercise.name ?? id;

  let body: ReactNode;
  if (view === "edit") body = <EditLast workout={workout} plan={plan} onSave={(change) => apply(change, "Last set saved.")} onBack={() => setView("actions")} />;
  else if (view === "swap") {
    body = (
      <SwapPicker
        workout={workout}
        history={history}
        plan={plan}
        from={id}
        onPick={(to) => {
          focus.current = to.exerciseId;
          apply((w) => swap(w, id, to), `${to.name} in place of ${name}.`);
        }}
        onBack={() => setView("actions")}
      />
    );
  } else if (view === "reorder") body = <Reorder workout={workout} onMove={attempt} onDone={close} />;
  else {
    const started = isStarted(workout, id);
    const skipped = row?.planned === 0;
    const last = lastLogged(workout) === id ? workout.logged.at(-1) : undefined;
    body = (
      <>
        <p className="sheet-sub">{skipped ? "Skipped today" : started ? `${row?.sets.length ?? 0} of ${row?.planned ?? 0} sets logged` : "Not started"}</p>
        <div className="menu-actions">
          {last && (
            <>
              <button className="menu-item" type="button" data-view="edit" onClick={() => setView("edit")}>
                Edit last set<span className="last">{`${kg(last.weight)} kg × ${last.reps} · RIR ${last.rir === MAX_LOGGED_RIR ? `${last.rir}+` : last.rir}`}</span>
              </button>
              <button className="menu-item" type="button" onClick={() => apply(undoLast, "Last set taken back.")}>
                Undo last set
              </button>
            </>
          )}
          {skipped ? (
            <button className="menu-item" type="button" onClick={() => apply((w) => putBack(w, id), `${name} put back, last.`)}>
              Put {name} back
            </button>
          ) : (
            <>
              <button className="menu-item" type="button" onClick={() => apply((w) => addSet(w, id), `Set added to ${name}.`)}>
                Add a set
              </button>
              {hasAddedToDo(workout, id) && (
                <button className="menu-item" type="button" onClick={() => apply((w) => removeAddedSet(w, id), `Added set taken off ${name}.`)}>
                  Remove the added set
                </button>
              )}
              {!started && (
                <button className="menu-item" type="button" data-view="swap" onClick={() => setView("swap")}>
                  Swap for another move
                </button>
              )}
              {reorderable(workout).length > 1 && (
                <button className="menu-item" type="button" data-view="reorder" onClick={() => setView("reorder")}>
                  Reorder moves
                </button>
              )}
              {skip(workout, id) !== workout && (
                <button className="menu-item" type="button" onClick={() => apply((w) => skip(w, id), `${name} skipped.`)}>
                  Skip {name}
                </button>
              )}
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <dialog
      className="sheet"
      ref={dialog}
      aria-labelledby={title}
      onClose={() => {
        dispatchEvent(new Event(SWAP));
        onClose(done.current);
        // The dialog gives focus back to the "more" button that opened it, unless a swap took that button away: then the
        // new move's button takes it, once the screen shows the swap.
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-more="${CSS.escape(focus.current)}"]`)?.focus();
        });
      }}
      onPointerDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => pressedBackdrop.current && e.target === e.currentTarget && close()}
    >
      <div className="sheet-body">
        <div className="sheet-head">
          <h2 id={title}>{view === "edit" ? "Edit last set" : view === "swap" ? `Swap ${name}` : view === "reorder" ? "Reorder moves" : name}</h2>
          <button className="icon-btn" type="button" aria-label="Close" onClick={close}>
            <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="m4.5 4.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {refused > 0 && (
          <p className="notice" data-tone="error" role="alert" key={refused}>
            Not changed: the session is being saved. Try again once it has saved.
          </p>
        )}
        <div ref={content}>{body}</div>
      </div>
    </dialog>
  );
};

const EditLast = ({ workout, plan, onSave, onBack }: { workout: InProgress; plan: Plan; onSave: (change: Change) => void; onBack: () => void }) => {
  const last = workout.logged.at(-1);
  const slot = workout.order[workout.logged.length - 1];
  const [weight, setWeight] = useState<number | null>(last?.weight ?? null);
  const typed = useRef<number | null>(null);
  const [reps, setReps] = useState<number | null>(last?.reps ?? null);
  const [rir, setRir] = useState<string | null>(last ? String(Math.min(last.rir, MAX_LOGGED_RIR)) : null);
  const ids = { weight: useId(), reps: useId(), rir: useId() };
  if (!last || !slot) return null;
  const equipment = plan.catalog.find((e) => e.id === slot.exerciseId)?.equipment;
  const increment = equipment ? INCREMENTS_KG[equipment] : 2.5;
  const name = workout.prescription.exercises.find((e) => e.exerciseId === slot.exerciseId)?.name ?? slot.exerciseId;
  return (
    <form
      className="stage"
      onSubmit={(e) => {
        e.preventDefault();
        if (weight !== null && reps !== null && rir !== null) onSave((w) => editLast(w, { weight, reps, rir: Number(rir) }));
      }}
    >
      <p className="sheet-sub">
        {name} · set {slot.setIndex + 1}
      </p>
      <label className="big-lab" htmlFor={ids.weight}>
        Weight
      </label>
      <NumberInput
        value={weight}
        onValueChange={(value, details) => {
          // As on the set card: the steppers move by the equipment increment, and a typed weight is kept as typed.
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
      >
        <NumberInputGroup className="big-field">
          <NumberInputDecrement className="step" aria-label="Decrease weight">
            −
          </NumberInputDecrement>
          <NumberInputControl id={ids.weight} className="big-num" inputMode="decimal" />
          <NumberInputIncrement className="step" aria-label="Increase weight">
            +
          </NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>
      <label className="big-lab" htmlFor={ids.reps}>
        Reps
      </label>
      <NumberInput value={reps} onValueChange={setReps} min={0} max={100} step={1}>
        <NumberInputGroup className="big-field">
          <NumberInputDecrement className="step" aria-label="Decrease reps">
            −
          </NumberInputDecrement>
          <NumberInputControl id={ids.reps} className="big-num" inputMode="numeric" />
          <NumberInputIncrement className="step" aria-label="Increase reps">
            +
          </NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>
      <span className="big-lab" id={ids.rir}>
        RIR
      </span>
      <SegmentedControl className="rir-seg" value={rir} onValueChange={setRir} aria-labelledby={ids.rir}>
        {RIR.map((v) => (
          <SegmentedControlItem key={v} value={v} aria-label={v === String(MAX_LOGGED_RIR) ? `${v} or more` : v}>
            {v === String(MAX_LOGGED_RIR) ? `${v}+` : v}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <button className="btn btn-primary" type="submit" disabled={weight === null || reps === null || rir === null}>
        Save set
      </button>
      <button className="btn btn-secondary" type="button" onClick={onBack}>
        Back
      </button>
    </form>
  );
};

/** A move to swap in, with its chip: the day's own move to go back to, or the plan's bridge swap. */
type Choice = { readonly target: PrescribedExercise; readonly chip: "planned" | "plan swap" | null };

/** The plan's other moves, its bridge swaps for this one first, each with the target its own history gives it. */
const choices = (workout: InProgress, history: readonly LoggedSession[], plan: Plan, from: ExerciseId): Choice[] => {
  // A move swapped in can go back to the day's own move.
  const original = workout.dropped.find((d) => d.kind === "swapped" && d.to === from)?.exerciseId;
  const inWorkout = new Set(workout.prescription.exercises.flatMap((e) => (e.exerciseId === original ? [] : [e.exerciseId])));
  const sets = workout.prescription.exercises.find((e) => e.exerciseId === from)?.targetSets;
  const bridged = new Set(plan.bridgeSwaps.flatMap((s) => (s.from === from ? [s.to] : s.to === from ? [s.from] : [])));
  const chip = (id: ExerciseId): Choice["chip"] => (id === original ? "planned" : bridged.has(id) ? "plan swap" : null);
  return plan.catalog
    .filter((e) => !inWorkout.has(e.id))
    .flatMap((e) => {
      try {
        // The day's own move comes back as it was prescribed; another comes in from its own history, for the sets the swap keeps.
        const own = e.id === original ? workout.prescription.exercises.find((x) => x.exerciseId === original) : undefined;
        const target = own ?? { ...prescribeExercise(history, plan, workout.prescription.date, e.id), ...(sets === undefined ? {} : { targetSets: sets }) };
        return [{ target, chip: chip(e.id) }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => Number(b.chip !== null) - Number(a.chip !== null));
};

const SwapPicker = (props: {
  workout: InProgress;
  history: readonly LoggedSession[];
  plan: Plan;
  from: ExerciseId;
  onPick: (to: PrescribedExercise) => void;
  onBack: () => void;
}) => {
  const { workout, history, plan, from } = props;
  // Prescribing every catalog move is the costly part, and the rest timer renders the screen each second.
  const list = useMemo(() => choices(workout, history, plan, from), [workout, history, plan, from]);
  return (
    <>
      <p className="sheet-sub">For today only. The move you swap out records nothing.</p>
      {list.length === 0 ? (
        <p className="sheet-sub">Every move in the plan is already in this workout.</p>
      ) : (
        <ul className="menu-actions" aria-label="Moves to swap in">
          {list.map(({ target, chip }) => (
            <li key={target.exerciseId}>
              <button className="menu-item" type="button" onClick={() => props.onPick(target)}>
                {target.name}
                {chip && <span className="chip">{chip}</span>}
                <Target dose={target} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="btn btn-secondary" type="button" onClick={props.onBack}>
        Back
      </button>
    </>
  );
};

const Arrow = ({ up }: { up: boolean }) => (
  <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d={up ? "M4.5 11 9 6.5l4.5 4.5" : "M4.5 7 9 11.5 13.5 7"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The moves not started, each with Move up and Move down. Focus stays on the button pressed as its move changes place. */
const Reorder = ({ workout, onMove, onDone }: { workout: InProgress; onMove: (change: Change) => boolean; onDone: () => void }) => {
  const blocks = reorderable(workout);
  const names = (ids: readonly ExerciseId[]) => ids.map((id) => workout.prescription.exercises.find((e) => e.exerciseId === id)?.name ?? id).join(" + ");
  const pressed = useRef<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const [said, setSaid] = useState("");
  useLayoutEffect(() => {
    if (pressed.current) list.current?.querySelector<HTMLElement>(`[data-key="${pressed.current}"]`)?.focus();
  }, [workout]);
  return (
    <>
      <p className="sheet-sub">Moves you have started stay where they are.</p>
      <ol className="reorder" ref={list}>
        {blocks.map((ids, i) => {
          const label = names(ids);
          const first = ids[0]!;
          const button = (by: -1 | 1) => {
            const edge = by < 0 ? i === 0 : i === blocks.length - 1;
            return (
              <button
                className="icon-btn"
                type="button"
                data-key={`${first} ${by}`}
                aria-label={`Move ${label} ${by < 0 ? "up" : "down"}`}
                aria-disabled={edge || undefined}
                onClick={() => {
                  if (edge || !onMove((w) => move(w, first, by))) return;
                  pressed.current = `${first} ${by}`;
                  setSaid(`${label} moved to ${i + by + 1} of ${blocks.length}.`);
                }}
              >
                <Arrow up={by < 0} />
              </button>
            );
          };
          return (
            <li key={first}>
              <span>{label}</span>
              {button(-1)}
              {button(1)}
            </li>
          );
        })}
      </ol>
      <p className="sr" role="status">
        {said}
      </p>
      <button className="btn btn-secondary" type="button" onClick={onDone}>
        Done
      </button>
    </>
  );
};

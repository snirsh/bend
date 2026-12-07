import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { INCREMENTS_KG } from "../../engine/config.ts";
import { nextSession } from "../../engine/prescribe.ts";
import type { ExerciseId, LoggedSession, SessionLetter } from "../../engine/types.ts";
import { sessionKey, toBackup } from "../backup.ts";
import { addSet, effectsOf, readDraft, readSet, removeSet, type Draft, type DraftErrors, type Effects } from "../past-session.ts";
import { today } from "../today.ts";
import { RoughNight } from "./App.tsx";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Target } from "./Dose.tsx";
import { kg } from "./format.ts";
import { ExerciseLog, Logged } from "./SessionDetail.tsx";
import { SetFields, type SetValues } from "./SetStage.tsx";

const LETTERS: readonly SessionLetter[] = ["A", "B", "C"];
const EMPTY: SetValues = { weight: null, reps: null, rir: null };

type Props = {
  readonly history: readonly LoggedSession[];
  readonly session: SessionApi;
  readonly onBack: () => void;
  /** Once the session is stored: its key, and what to say about it on the screen that shows it. */
  readonly onSaved: (key: string, status: string) => void;
};

type Step = { readonly kind: "form" } | { readonly kind: "confirm"; readonly session: LoggedSession };

/**
 * A finished session entered by hand for a date up to today, then checked on a confirm step and stored as Import backup
 * stores one (useSession.importFile), so the sync sends it like any other. Reached from Progress, so never mid-workout.
 */
export const PastSession = ({ history, session, onBack, onSaved }: Props) => {
  const now = today();
  const { plan, nameOf } = session;
  const [draft, setDraft] = useState<Draft>(() => {
    let letter: SessionLetter = "A";
    try {
      letter = nextSession(history, plan, now).letter;
    } catch {}
    return { date: "", letter, roughNight: false, moves: [] };
  });
  const dayOf = (letter: SessionLetter) => plan.days[letter].blocks.flatMap((b) => (b.kind === "straight" ? [b.exercise] : b.exercises));
  const dayIds = dayOf(draft.letter);
  const [move, setMove] = useState<ExerciseId | undefined>(() => dayIds[0] ?? plan.catalog[0]?.id);
  const [values, setValues] = useState(EMPTY);
  /** The last set added or removed, or why a set could not be added: said under Add set, and to a screen reader. */
  const [said, setSaid] = useState("");
  const [errors, setErrors] = useState<DraftErrors>({});
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // From the history as it is now, as a sync can land or the day turn on the confirm step, and held while Save runs, so the
  // session it stores is not shown as already saved before the screen moves on.
  const effects = useMemo(() => step.kind === "confirm" && effectsOf(history, step.session, plan, now), [saving || history, step, plan, now]);
  const id = useId();
  const main = useRef<HTMLElement>(null);
  const shown = useRef(step.kind);
  // The confirm step starts at its heading, the summary's. Back on the form, focus returns to the button that opened it.
  useLayoutEffect(() => {
    if (shown.current === step.kind) return;
    shown.current = step.kind;
    window.scrollTo(0, 0);
    main.current?.querySelector<HTMLElement>(step.kind === "form" ? "[data-review]" : "h1")?.focus();
  }, [step.kind]);

  const change = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    // A change clears the error of the field it fixes, and keeps the other's.
    setErrors((e) => ("date" in patch ? { sets: e.sets } : "moves" in patch ? { date: e.date } : e));
  };
  const exercise = plan.catalog.find((e) => e.id === move);
  const increment = exercise ? INCREMENTS_KG[exercise.equipment] : 2.5;

  const add = () => {
    const read = readSet(values);
    if (!read.ok) return setSaid(read.error);
    // Only a plan with no moves at all leaves none to pick.
    if (!move) return;
    const moves = addSet(draft.moves, move, read.set);
    change({ moves });
    setSaid(`Set ${moves.find((m) => m.exerciseId === move)?.sets.length} of ${nameOf(move)} added.`);
  };

  const review = () => {
    const read = readDraft(draft, now);
    if (!read.ok) {
      setErrors(read.errors);
      // After the render that marks them, the first field in error takes focus, so its message is read with it.
      requestAnimationFrame(() => main.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus());
      return;
    }
    setProblem(null);
    setStep({ kind: "confirm", session: read.session });
  };

  const save = async (logged: LoggedSession) => {
    setSaving(true);
    try {
      const result = await session.importFile(new Blob([JSON.stringify(toBackup([logged], new Date().toISOString()))]));
      if (!result.ok) return setProblem(result.message);
      // Stored since Review, by another tab or a sync: the history now holds it, so the step says so, from its heading.
      if (result.added === 0) return main.current?.querySelector("h1")?.focus();
      onSaved(sessionKey(logged), "Session added.");
    } catch (e) {
      setProblem(`The session was not saved (${e}). Try again.`);
    } finally {
      setSaving(false);
    }
  };

  // Not while Save runs: the session it stores opens next, and an edit made meanwhile would be lost.
  const toForm = () => saving || setStep({ kind: "form" });
  const described = (error: string | undefined, name: string) => (error ? { "aria-invalid": true, "aria-describedby": `${id}${name}-error` } : {});
  const errorLine = (error: string | undefined | null, name: string) =>
    error && (
      <p className="field-error" id={`${id}${name}-error`}>
        {error}
      </p>
    );

  return (
    <>
      <AppBar meta="add a past session" session={session} back={step.kind === "form" ? onBack : toForm} backLabel={step.kind === "form" ? "Progress" : "Back to edit"} />
      <main className="main past" ref={main}>
        {step.kind === "confirm" ? (
          <>
            <Logged session={step.session} nameOf={nameOf} />
            {!effects || effects.kind === "duplicate" ? (
              <p className="notice" data-tone="error" role="alert">
                This exact session is already saved. Saving it again would add nothing.
              </p>
            ) : (
              <>
                <Effect effects={effects} nameOf={nameOf} />
                {problem && (
                  <p className="notice" data-tone="error" role="alert">
                    {problem}
                  </p>
                )}
                <p className="notice">A saved session can’t be edited or deleted. Entering it again adds a second session.</p>
                <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void save(step.session)}>
                  {saving ? "Saving…" : "Save session"}
                </button>
              </>
            )}
            <button className="btn btn-secondary" type="button" disabled={saving} onClick={toForm}>
              Back to edit
            </button>
          </>
        ) : (
          <>
            <div className="title">
              <h1>Add a past session</h1>
              <p className="sub">A workout you did but didn’t log, today or before.</p>
            </div>
            <section className="card stage" aria-label="Session">
              <label className="big-lab" htmlFor={`${id}date`}>
                Date
              </label>
              <input
                id={`${id}date`}
                className="field"
                type="date"
                max={now}
                value={draft.date}
                onChange={(e) => change({ date: e.currentTarget.value })}
                {...described(errors.date, "date")}
              />
              {errorLine(errors.date, "date")}
              <span className="big-lab" id={`${id}letter`}>
                Session
              </span>
              <SegmentedControl
                className="rir-seg"
                value={draft.letter}
                onValueChange={(v) => {
                  const letter = LETTERS.find((l) => l === v) ?? draft.letter;
                  change({ letter });
                  // The picker opens on the new session's first move.
                  setMove(dayOf(letter)[0] ?? move);
                }}
                aria-labelledby={`${id}letter`}
              >
                {LETTERS.map((l) => (
                  <SegmentedControlItem key={l} value={l}>
                    {l}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <RoughNight checked={draft.roughNight} onChange={(roughNight) => change({ roughNight })} />
            </section>
            <section className="card" aria-label="Sets entered">
              {draft.moves.length === 0 ? (
                <p className="card-empty">No sets yet.</p>
              ) : (
                draft.moves.map((m) => (
                  <ExerciseLog
                    key={m.exerciseId}
                    name={nameOf(m.exerciseId)}
                    sets={m.sets}
                    onRemove={(i) => {
                      change({ moves: removeSet(draft.moves, m.exerciseId, i) });
                      setSaid(`Set ${i + 1} of ${nameOf(m.exerciseId)} removed.`);
                      // Its button goes, with its table once the move has no set left: focus waits on the move picker.
                      document.getElementById(`${id}move`)?.focus();
                    }}
                  />
                ))
              )}
              {errorLine(errors.sets, "move")}
            </section>
            <form
              className="card stage"
              aria-label="Add a set"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <label className="big-lab" htmlFor={`${id}move`}>
                Move
              </label>
              <select
                id={`${id}move`}
                className="field"
                value={move ?? ""}
                onChange={(e) => setMove(plan.catalog.find((x) => x.id === e.currentTarget.value)?.id)}
                {...described(errors.sets, "move")}
              >
                {(
                  [
                    [`Session ${draft.letter}`, dayIds],
                    ["Other moves", plan.catalog.flatMap((e) => (dayIds.includes(e.id) ? [] : [e.id]))],
                  ] as const
                ).map(
                  ([label, ids]) =>
                    ids.length > 0 && (
                      <optgroup key={label} label={label}>
                        {ids.map((m) => (
                          <option key={m} value={m}>
                            {nameOf(m)}
                          </option>
                        ))}
                      </optgroup>
                    ),
                )}
              </select>
              <SetFields values={values} onChange={setValues} increment={increment} hints={{ weight: `kg · ±${kg(increment)}`, reps: "", rir: "reps in reserve" }} />
              <button className="btn btn-secondary" type="submit">
                Add set
              </button>
              <p className="log-hint" role="status">
                {said}
              </p>
            </form>
            <button className="btn btn-primary" type="button" data-review="" onClick={review}>
              Review and save
            </button>
          </>
        )}
      </main>
    </>
  );
};

/** What saving does beyond history, each line only when it applies. */
const Effect = ({ effects: { todayDone, nextLetter, targets }, nameOf }: { effects: Extract<Effects, { kind: "new" }>; nameOf: SessionApi["nameOf"] }) =>
  todayDone || nextLetter || targets.length > 0 ? (
    <div className="notice">
      {(todayDone || nextLetter) && (
        <p>
          {todayDone ? "This counts as today’s session: Today will show done" : "It becomes your latest session"}
          {nextLetter ? ` and the next letter becomes ${nextLetter}.` : "."}
        </p>
      )}
      {targets.length > 0 && <p>From these sets, next targets change:</p>}
      <ul>
        {targets.map(({ before, after }) => (
          <li key={after.exerciseId}>
            {nameOf(after.exerciseId)}: <Target dose={before} /> to <Target dose={after} />
          </li>
        ))}
      </ul>
    </div>
  ) : null;

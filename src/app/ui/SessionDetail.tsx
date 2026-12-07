import { useId, useLayoutEffect } from "react";
import type { LoggedSession } from "../../engine/types.ts";
import type { SheetSession } from "../spreadsheet.ts";
import { findSession, findSheet, setCount } from "../sessions.ts";
import { today } from "../today.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { cross } from "./Cues.tsx";
import { dayIn, kg, plural } from "./format.ts";

type Props = {
  readonly history: readonly LoggedSession[];
  readonly sheets: readonly SheetSession[];
  readonly session: SessionApi;
  readonly sessionKey: string;
  /** What the screen that opened this one has to say about it, such as that the session was just added. */
  readonly status?: string | undefined;
  readonly onBack: () => void;
};

export const SessionDetail = ({ history, sheets, session, sessionKey, status, onBack }: Props) => {
  useLayoutEffect(() => window.scrollTo(0, 0), []);
  const logged = findSession(history, sessionKey);
  const sheet = logged ? null : findSheet(sheets, sessionKey);
  return (
    <>
      <AppBar meta="session history" session={session} back={onBack} backLabel="Progress" />
      <main className="main">
        {status && (
          // An alert, as a status that arrives with its text is not reliably read, and the screen's heading takes focus.
          <p className="notice" data-tone="ok" role="alert">
            {status}
          </p>
        )}
        {logged ? (
          <Logged session={logged} nameOf={session.nameOf} />
        ) : sheet ? (
          <Sheet sheet={sheet} nameOf={session.nameOf} />
        ) : (
          <>
            <div className="title">
              <h1>Session not found</h1>
              <p className="sub">This session is not on this device.</p>
            </div>
            <button className="btn btn-secondary" type="button" onClick={onBack}>
              Back to Progress
            </button>
          </>
        )}
      </main>
    </>
  );
};

type NameOf = SessionApi["nameOf"];

type SetRow = { readonly weight: number; readonly reps: number; readonly rir?: number };

export const Logged = ({ session, nameOf }: { session: LoggedSession; nameOf: NameOf }) => (
  <>
    <div className="title">
      {/* It takes focus as the add-past-session confirm step opens. */}
      <h1 tabIndex={-1}>Session {session.letter}</h1>
      <div className="sub">
        {dayIn(session.date, today())} · {plural(setCount(session), "set")} · {plural(session.exercises.length, "move")}
        {session.tags.includes("rough-night") ? " · rough night" : ""}
      </div>
    </div>
    <div className="card">
      {session.exercises.map((exercise, i) => (
        <ExerciseLog key={i} name={nameOf(exercise.exerciseId)} sets={exercise.sets} />
      ))}
    </div>
  </>
);

/** A spreadsheet session: its moves by the names the app knows them by, or the sheet's, and no RIR, which the sheet lacks. */
const Sheet = ({ sheet, nameOf }: { sheet: SheetSession; nameOf: NameOf }) => (
  <>
    <div className="title">
      <h1>{sheet.letter ? `Session ${sheet.letter}` : "Session"}</h1>
      <div className="sub">
        {dayIn(sheet.date, today())} · from your spreadsheet · {plural(setCount(sheet), "set")} · {plural(sheet.exercises.length, "move")}
      </div>
    </div>
    <div className="card">
      {sheet.exercises.length === 0 ? (
        <p className="card-empty">No done sets with a weight and reps in the spreadsheet for this session.</p>
      ) : (
        sheet.exercises.map((exercise, i) => {
          const known = exercise.exerciseId === null ? exercise.name : nameOf(exercise.exerciseId);
          return <ExerciseLog key={i} name={known === exercise.exerciseId ? exercise.name : known} sets={exercise.sets} />;
        })
      )}
    </div>
  </>
);

/**
 * The RIR column shows when the sets have one: app sessions always do, spreadsheet sessions never. With `onRemove`, each set
 * has a button that takes it off, as the add-past-session form lists the sets entered so far.
 */
export const ExerciseLog = ({ name, sets, onRemove }: { name: string; sets: readonly SetRow[]; onRemove?: (index: number) => void }) => {
  const id = useId();
  const rir = sets.some((set) => set.rir !== undefined);
  return (
    <div className="logged-ex">
      <h2 id={id}>{name}</h2>
      <table className="set-table" aria-labelledby={id}>
        <thead>
          <tr>
            <th scope="col">Set</th>
            <th scope="col">
              <span aria-hidden="true">kg</span>
              <span className="sr">Weight in kg</span>
            </th>
            <th scope="col">Reps</th>
            {rir && <th scope="col">RIR</th>}
            {onRemove && (
              <th scope="col">
                <span className="sr">Remove</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {sets.map((set, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              <td>{kg(set.weight)}</td>
              <td>{set.reps}</td>
              {rir && <td>{set.rir}</td>}
              {onRemove && (
                <td>
                  <button className="icon-btn" type="button" aria-label={`Remove set ${i + 1} of ${name}`} onClick={() => onRemove(i)}>
                    {cross}
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

import { useId, useLayoutEffect } from "react";
import type { LoggedExercise, LoggedSession } from "../../engine/types.ts";
import { findSession, setCount } from "../sessions.ts";
import { today } from "../today.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { dayIn, kg, plural } from "./format.ts";

type Props = {
  readonly history: readonly LoggedSession[];
  readonly session: SessionApi;
  readonly sessionKey: string;
  readonly onBack: () => void;
};

export const SessionDetail = ({ history, session, sessionKey, onBack }: Props) => {
  useLayoutEffect(() => window.scrollTo(0, 0), []);
  const logged = findSession(history, sessionKey);
  return (
    <>
      <AppBar meta="session history" session={session} back={onBack} backLabel="Progress" />
      <main className="main">
        {logged ? (
          <Logged session={logged} nameOf={session.nameOf} />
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

const Logged = ({ session, nameOf }: { session: LoggedSession; nameOf: NameOf }) => (
  <>
    <div className="title">
      <h1>Session {session.letter}</h1>
      <div className="sub">
        {dayIn(session.date, today())} · {plural(setCount(session), "set")} · {plural(session.exercises.length, "move")}
        {session.tags.includes("rough-night") ? " · rough night" : ""}
      </div>
    </div>
    <div className="card">
      {session.exercises.map((exercise, i) => (
        <ExerciseLog key={i} exercise={exercise} nameOf={nameOf} />
      ))}
    </div>
  </>
);

const ExerciseLog = ({ exercise, nameOf }: { exercise: LoggedExercise; nameOf: NameOf }) => {
  const id = useId();
  return (
    <div className="logged-ex">
      <h2 id={id}>{nameOf(exercise.exerciseId)}</h2>
      <table className="set-table" aria-labelledby={id}>
        <thead>
          <tr>
            <th scope="col">Set</th>
            <th scope="col">
              <span aria-hidden="true">kg</span>
              <span className="sr">Weight in kg</span>
            </th>
            <th scope="col">Reps</th>
            <th scope="col">RIR</th>
          </tr>
        </thead>
        <tbody>
          {exercise.sets.map((set, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              <td>{kg(set.weight)}</td>
              <td>{set.reps}</td>
              <td>{set.rir}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

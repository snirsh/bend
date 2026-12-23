import { useLayoutEffect } from "react";
import type { LoggedSession, SessionLetter } from "../../engine/types.ts";
import { movementCues } from "../cues.ts";
import { previewDay, type DayPreview, type PreviewExercise } from "../preview.ts";
import { today } from "../today.ts";
import type { TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Cues, CueText } from "./Cues.tsx";
import { Dose } from "./Dose.tsx";
import { kg, plural } from "./format.ts";
import { MoveVisual } from "./MoveVisual.tsx";
import { TrainerNotes } from "./Week.tsx";

type Props = {
  readonly history: readonly LoggedSession[];
  readonly session: SessionApi;
  readonly notes: readonly TrainerNote[];
  readonly letter: SessionLetter;
  readonly onBack: () => void;
  readonly onStart: () => void;
};

export const Preview = ({ history, session, notes, letter, onBack, onStart }: Props) => {
  useLayoutEffect(() => window.scrollTo(0, 0), []);
  const preview = previewDay(history, session.plan, session.week, today(), letter, notes, movementCues, session.sheets);
  const mode = preview.kind === "ready" && preview.mode !== "normal" ? ` · ${preview.mode}` : "";
  return (
    <>
      <AppBar meta={`session ${letter} preview${mode}`} session={session} back={onBack} />
      <main className="main">
        <div className="title">
          <h1>Session {letter}</h1>
          {preview.kind === "ready" && preview.exercises.length > 0 && (
            <div className="sub">
              {summary(preview.exercises)}
              {mode}
            </div>
          )}
        </div>
        {preview.kind === "refused" ? (
          <p className="notice" data-tone="error" role="alert">
            {preview.message}
          </p>
        ) : (
          <Ready preview={preview} onStart={onStart} />
        )}
      </main>
    </>
  );
};

const summary = (exercises: readonly PreviewExercise[]): string => {
  const sets = exercises.reduce((n, e) => n + e.sets, 0);
  return `${plural(sets, "set")} · ${plural(exercises.length, "move")}`;
};

const Ready = ({ preview, onStart }: { preview: Extract<DayPreview, { kind: "ready" }>; onStart: () => void }) => (
  <>
    <div className="card">
      {preview.exercises.length === 0 ? (
        <p className="card-empty">No exercises planned for session {preview.letter} yet.</p>
      ) : (
        <ol className="planned-list">
          {preview.exercises.map((e) => (
            <Planned key={e.exerciseId} exercise={e} />
          ))}
        </ol>
      )}
      {preview.start ? (
        <button className={preview.start.anyway ? "btn btn-secondary" : "btn btn-primary"} type="button" onClick={onStart}>
          {preview.start.anyway ? "Start this workout anyway" : "Start this workout"}
        </button>
      ) : (
        preview.exercises.length > 0 && <p className="card-empty">Only the next session in the rotation can start.</p>
      )}
    </div>
    {preview.notes.length > 0 && <TrainerNotes notes={preview.notes} />}
  </>
);

const Planned = ({ exercise }: { exercise: PreviewExercise }) => {
  const { weight, targetRpe, cue } = exercise;
  const target =
    weight === null ? (
      <span className="target" data-empty="">
        Pick a starting weight
      </span>
    ) : (
      <span className="target">
        {kg(weight)} kg{targetRpe === undefined ? "" : ` · RPE ${targetRpe}`}
      </span>
    );
  return (
    <li className="planned">
      <div className="planned-head">
        <h2>{exercise.name}</h2>
        <Dose exercise={exercise} />
      </div>
      {cue ? (
        <Cues cue={cue} name={exercise.name}>
          {target}
        </Cues>
      ) : (
        target
      )}
      <MoveVisual exercise={exercise}>
        {cue ? (
          <CueText cue={cue} />
        ) : (
          <div className="cue-text">
            <p>No cue for this move yet.</p>
          </div>
        )}
      </MoveVisual>
    </li>
  );
};

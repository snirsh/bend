import { useLayoutEffect } from "react";
import type { LoggedSession, RepRange, SessionLetter } from "../../engine/types.ts";
import { DEFAULT_WEEK } from "../../plan/week.ts";
import { movementCues } from "../cues.ts";
import { previewDay, type DayPreview, type PreviewExercise } from "../preview.ts";
import { today } from "../today.ts";
import type { TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Cues } from "./Cues.tsx";
import { kg } from "./format.ts";
import { activePlan } from "./useSession.ts";
import { TrainerNotes, useRefreshOnShow } from "./Week.tsx";

type Props = {
  readonly history: readonly LoggedSession[];
  readonly session: SessionApi;
  readonly notes: readonly TrainerNote[];
  readonly letter: SessionLetter;
  readonly onBack: () => void;
  readonly onStart: () => void;
};

/**
 * Read-only: session `letter` as the workout would prescribe it today, from the history on this device, so it works
 * offline and signed out. Only the session today's start control opens can start from here.
 */
export const Preview = ({ history, session, notes, letter, onBack, onStart }: Props) => {
  useRefreshOnShow();
  useLayoutEffect(() => window.scrollTo(0, 0), []);
  const preview = previewDay(history, activePlan, DEFAULT_WEEK, today(), letter, notes, movementCues);
  const mode = preview.kind === "ready" && preview.mode !== "normal" ? ` · ${preview.mode}` : "";
  return (
    <>
      <AppBar meta={`session ${letter} preview${mode}`} session={session} back={onBack} />
      <main className="main">
        <div className="pair">
          <h1>Session {letter}</h1>
          {preview.kind === "ready" && preview.exercises.length > 0 && <div className="sub">{summary(preview.exercises)}</div>}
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

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

const summary = (exercises: readonly PreviewExercise[]): string => {
  const sets = exercises.reduce((n, e) => n + e.sets, 0);
  return `${plural(sets, "set")} · ${plural(exercises.length, "move")}`;
};

const Ready = ({ preview, onStart }: { preview: Extract<DayPreview, { kind: "ready" }>; onStart: () => void }) => (
  <>
    {preview.exercises.length === 0 ? (
      <p className="now empty">No exercises planned for session {preview.letter} yet.</p>
    ) : (
      <ol className="planned-list">
        {preview.exercises.map((e) => (
          <Planned key={e.exerciseId} exercise={e} />
        ))}
      </ol>
    )}
    {preview.start ? (
      <button className={preview.start.anyway ? "tbtn block" : "log-btn"} type="button" onClick={onStart}>
        {preview.start.anyway ? "Start this workout anyway" : "Start this workout"}
      </button>
    ) : (
      preview.exercises.length > 0 && <p className="log-hint">Only the next session in the rotation can start.</p>
    )}
    {/* Last, so notes that arrive late shift nothing above them. */}
    {preview.notes.length > 0 && <TrainerNotes notes={preview.notes} />}
  </>
);

const reps = ({ min, max }: RepRange): string => (min === max ? `${min}` : `${min}–${max}`);

/** "3 × 8–10" on screen, "3 sets of 8 to 10 reps" to a screen reader. */
const Dose = ({ exercise: { sets, repRange } }: { exercise: PreviewExercise }) => (
  <span className="last">
    <span aria-hidden="true">
      {sets} × {reps(repRange)}
    </span>
    <span className="sr">
      {plural(sets, "set")} of {repRange.min === repRange.max ? repRange.min : `${repRange.min} to ${repRange.max}`} reps
    </span>
  </span>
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
      {cue ? <Cues cue={cue}>{target}</Cues> : target}
    </li>
  );
};

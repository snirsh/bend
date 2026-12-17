import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { CalendarDate, LoggedSession, SessionLetter } from "../../engine/types.ts";
import { isTrainingDay, weekday, weekEnd, weekMinimum, weekNudge, weekSlots, weekStart, type Slot, type Weekday } from "../../plan/week.ts";
import { movementCues } from "../cues.ts";
import { previewDay, todaysStart, type DayPreview } from "../preview.ts";
import { today } from "../today.ts";
import type { PlanApproval, TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Dose } from "./Dose.tsx";
import { dayOfMonth, localDay, month, shortDate } from "./format.ts";
import type { AnswerState, ShownApproval, Verdict } from "./useTrainerFeed.ts";

const DAYS: Readonly<Record<Weekday, string>> = { 0: "Sunday", 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday" };

/** "Jan 4 – 10", or "Jan 28 – Feb 3" when the week crosses a month. */
const weekRange = (date: CalendarDate): string => {
  const [start, end] = [weekStart(date), weekEnd(date)];
  return `${month(start)} ${dayOfMonth(start)} – ${month(end) === month(start) ? "" : `${month(end)} `}${dayOfMonth(end)}`;
};

/** The trainer's notes as plain text with their line breaks: React escapes the body, so markup shows as written. */
export const TrainerNotes = ({ notes }: { notes: readonly TrainerNote[] }) => {
  const id = useId();
  return (
    <section data-trainer="notes" className="card note-card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Trainer notes
      </h2>
      {notes.length === 0 ? (
        <p className="card-empty">No notes yet. Notes from your trainer will show here.</p>
      ) : (
        <ul className="notes">
          {notes.map((note) => (
            <li key={note.id}>
              <p>{note.body}</p>
              <time className="last" dateTime={note.createdAt}>
                {localDay(note.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

const PENDING: Readonly<Record<Exclude<Slot["status"], "done">, string>> = { next: "Next", open: "Open", optional: "Optional", missed: "Missed" };

const statusOf = (slot: Slot): string => (slot.status === "done" ? `Done · ${DAYS[weekday(slot.date)].slice(0, 3)} ${dayOfMonth(slot.date)}` : PENDING[slot.status]);

const chevron = (
  <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
    <path d="m3.8 2 3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const MARK: Readonly<Partial<Record<Slot["status"], ReactNode>>> = {
  done: (
    <svg className="slot-mark" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="m3 7.4 2.6 2.6L11 4.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  missed: (
    <svg className="slot-mark" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3.5 7h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
  next: <span className="dot" aria-hidden="true" />,
};

type Today = "training" | "done" | "rest";
const TITLE: Readonly<Record<Today, string>> = { training: "Training day", done: "Done for today", rest: "Rest day" };

export const useReturnFocus = (find: () => HTMLElement | null | undefined) => {
  useLayoutEffect(() => {
    const el = find();
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }, []);
};

type Props = {
  history: readonly LoggedSession[];
  session: SessionApi;
  notes: readonly TrainerNote[];
  message?: { title: string; text: string } | undefined;
  approvals: readonly ShownApproval[];
  onAnswer: (approval: PlanApproval, verdict: Verdict) => Promise<void>;
  returnSlot: number | undefined;
  onPreview: (letter: SessionLetter, slot: number) => void;
  onProgress: () => void;
};

export const Week = ({ message, history, session, notes, approvals, onAnswer, returnSlot, onPreview, onProgress }: Props) => {
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  useReturnFocus(() => (returnSlot === undefined ? null : list.current?.querySelectorAll("button")[returnSlot]));
  const now = today();
  const { plan, week } = session;
  const slots = weekSlots(history, week, now);
  const done = slots.filter((s) => s.status === "done").length;
  const minimum = weekMinimum(week);
  const day: Today = history.some((s) => s.date === now) ? "done" : isTrainingDay(week, now) ? "training" : "rest";
  const start = todaysStart(history, plan, week, now);
  // The session Start opens, as its preview lists it: the same doses, start rule and notes.
  const next = start.kind === "refused" ? start : previewDay(history, plan, week, now, start.letter, notes, movementCues, session.sheets);
  return (
    <>
      <AppBar title="This Week" meta={weekRange(now)} session={session} />
      <main className="main week">
        <div className="week-line">
          <p>
            {DAYS[weekday(now)]} · {done} done · minimum {minimum}
          </p>
          <button className="text-btn" type="button" onClick={onProgress}>
            Progress
            {chevron}
          </button>
        </div>
        {weekNudge(history, week, now) && (
          <p className="notice" role="status">
            Every training day left counts toward {minimum} session{minimum === 1 ? "" : "s"}.
          </p>
        )}
        <section aria-labelledby={id}>
          <h2 className="sr" id={id}>
            Sessions this week
          </h2>
          <ol className="tiles" ref={list}>
            {slots.map((slot, i) => (
              <li className="slot" data-state={slot.status} key={i}>
                <button className="slot-btn" type="button" aria-label={`Session ${slot.letter}, ${statusOf(slot)}, preview`} onClick={() => onPreview(slot.letter, i)}>
                  <span className="slot-top">
                    <span className="slot-letter">{slot.letter}</span>
                    {MARK[slot.status]}
                  </span>{" "}
                  <span className="slot-status">
                    <span>{statusOf(slot)}</span>
                    {chevron}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </section>
        {next.kind === "refused" ? (
          <p className="notice" data-tone="error" role="alert">
            {next.message}
          </p>
        ) : (
          <TodayCard day={day} next={next} onStart={session.startNext} />
        )}
        {message && (
          <section className="card note-card" data-trainer="message">
            <h2 className="card-head">{message.title}</h2>
            <p className="plan-body">{message.text}</p>
          </section>
        )}
        {approvals.map(({ approval, state }) => (
          <PlanChange key={approval.questionId} approval={approval} state={state} onAnswer={onAnswer} />
        ))}
        <TrainerNotes notes={next.kind === "refused" ? [] : next.notes} />
      </main>
    </>
  );
};

/** What today is, then the next session: its moves and doses, and Start by This Week's rule (todaysStart). */
const TodayCard = ({ day, next, onStart }: { day: Today; next: Extract<DayPreview, { kind: "ready" }>; onStart: () => void }) => {
  const id = useId();
  const { letter, exercises, start } = next;
  return (
    <section className="card today" aria-labelledby={id}>
      <div className="today-head">
        <h2 className="card-head" id={id}>
          {day === "training" && <span className="dot" aria-hidden="true" />}
          {TITLE[day]}
        </h2>
        <span className="today-letter" aria-hidden="true">
          {letter}
        </span>
      </div>
      <p className="today-title">Session {letter}</p>
      {exercises.length === 0 ? (
        <p className="card-empty">No exercises planned for session {letter} yet.</p>
      ) : (
        <ol className="today-list">
          {exercises.map((e) => (
            <li key={e.exerciseId}>
              <span>{e.name}</span>
              <Dose exercise={e} />
            </li>
          ))}
        </ol>
      )}
      {start && (
        <button className={start.anyway ? "btn btn-secondary" : "btn btn-primary"} type="button" onClick={onStart}>
          {start.anyway ? "Start workout anyway" : "Start workout"} · {letter}
        </button>
      )}
    </section>
  );
};

const subscribeOnline = (change: () => void) => {
  window.addEventListener("online", change);
  window.addEventListener("offline", change);
  return () => {
    window.removeEventListener("online", change);
    window.removeEventListener("offline", change);
  };
};

const DONE: Readonly<Record<Verdict, string>> = { accept: "Accepted. Your trainer can now switch to this plan.", reject: "Rejected." };

/**
 * The trainer's proposed plan, with Accept and Reject. Offline the card stays, with both buttons off and a line saying why.
 * The body and reason are plain text: React escapes them. The summary shows only what the proposal sets.
 */
const PlanChange = ({ approval, state, onAnswer }: { approval: PlanApproval; state: AnswerState; onAnswer: Props["onAnswer"] }) => {
  const id = useId();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine);
  const sending = state === "sending";
  const verdict = state === "accept" || state === "reject" ? state : null;
  const done = useRef<HTMLParagraphElement>(null);
  // The button pressed here, until its answer settles. Disabled while sending, it lost focus: focus goes back to it on a
  // failure, and to the line that replaces both on success. A card that opens already answered or sending takes no focus.
  const pressed = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (sending || !pressed.current) return;
    if (verdict) done.current?.focus();
    else if (state === "failed") pressed.current.focus();
    // An effect of a render from before the tap can run after it: it settles nothing, so it keeps the button.
    else return;
    pressed.current = null;
  }, [state]);
  const send = (answer: Verdict, button: HTMLButtonElement) => {
    pressed.current = button;
    void onAnswer(approval, answer);
  };
  return (
    <section data-trainer={approval.questionId} className="card note-card plan-card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Plan change
      </h2>
      <p className="plan-body">{approval.body}</p>
      {approval.reason && <p className="card-empty plan-body">{approval.reason}</p>}
      <ul className="today-list">
        {approval.effectiveWeek && (
          <li>
            <span>Starts</span>
            <span>Week of {shortDate(approval.effectiveWeek)}</span>
          </li>
        )}
        <li>
          <span>Training days</span>
          <span>{approval.trainingDays.map((d) => DAYS[d].slice(0, 3)).join(", ")}</span>
        </li>
        <li>
          <span>Sessions a week</span>
          <span>{approval.slotsPerWeek}</span>
        </li>
      </ul>
      {verdict ? (
        <p className="card-empty" role="status" tabIndex={-1} ref={done}>
          {DONE[verdict]}
        </p>
      ) : (
        <>
          {state === "failed" && (
            <p className="notice plan-error" data-tone="error" role="alert">
              Your answer was not sent. Try again.
            </p>
          )}
          {!online && <p className="card-empty">Connect to answer.</p>}
          <button
            className="btn btn-primary"
            type="button"
            aria-label="Accept plan change"
            disabled={sending || !online}
            onClick={(e) => send("accept", e.currentTarget)}
          >
            Accept
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            aria-label="Reject plan change"
            disabled={sending || !online}
            onClick={(e) => send("reject", e.currentTarget)}
          >
            Reject
          </button>
        </>
      )}
    </section>
  );
};

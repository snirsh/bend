import { useEffect, useId, useLayoutEffect, useReducer, useRef, type ReactNode } from "react";
import type { CalendarDate, LoggedSession, SessionLetter } from "../../engine/types.ts";
import { DEFAULT_WEEK, isTrainingDay, weekday, weekEnd, weekMinimum, weekNudge, weekSlots, weekStart, type Slot, type Weekday } from "../../plan/week.ts";
import { movementCues } from "../cues.ts";
import { previewDay, todaysStart, type DayPreview } from "../preview.ts";
import { today } from "../today.ts";
import type { TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Dose } from "./Dose.tsx";
import { dayOfMonth, localDay, month } from "./format.ts";
import { activePlan } from "./useSession.ts";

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
    <section className="card note-card" aria-labelledby={id}>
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

/** The mark in a tile's corner. Open and optional have none. */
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

/** Renders again at local midnight while the page is in view, and when it comes back into view, so a screen left open overnight shows the new day. */
const msUntilMidnight = (now: Date): number => {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
};

export const useRefreshOnShow = () => {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const arm = () => {
      clear();
      if (document.visibilityState !== "visible") return;
      timer = setTimeout(() => {
        refresh();
        arm();
      }, msUntilMidnight(new Date()));
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        refresh();
        arm();
      } else {
        clear();
      }
    };
    arm();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clear();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
};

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
  returnSlot: number | undefined;
  onPreview: (letter: SessionLetter, slot: number) => void;
  onProgress: () => void;
};

export const Week = ({ history, session, notes, returnSlot, onPreview, onProgress }: Props) => {
  useRefreshOnShow();
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  useReturnFocus(() => (returnSlot === undefined ? null : list.current?.querySelectorAll("button")[returnSlot]));
  const now = today();
  const slots = weekSlots(history, DEFAULT_WEEK, now);
  const done = slots.filter((s) => s.status === "done").length;
  const minimum = weekMinimum(DEFAULT_WEEK);
  const day: Today = history.some((s) => s.date === now) ? "done" : isTrainingDay(DEFAULT_WEEK, now) ? "training" : "rest";
  const start = todaysStart(history, activePlan, DEFAULT_WEEK, now);
  // The session Start opens, as its preview lists it: the same doses, start rule and notes.
  const next = start.kind === "refused" ? start : previewDay(history, activePlan, DEFAULT_WEEK, now, start.letter, notes, movementCues);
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
        {weekNudge(history, DEFAULT_WEEK, now) && (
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

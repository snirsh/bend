import { useEffect, useId, useLayoutEffect, useReducer, useRef } from "react";
import type { CalendarDate, LoggedSession, SessionLetter } from "../../engine/types.ts";
import { DEFAULT_WEEK, isTrainingDay, weekday, weekEnd, weekMinimum, weekNudge, weekSlots, weekStart, type Slot, type Weekday } from "../../plan/week.ts";
import { todaysStart } from "../preview.ts";
import { today } from "../today.ts";
import { notesFor, type TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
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
    <section className="now done-card" aria-labelledby={id}>
      <h2 className="big-lab" id={id} style={{ margin: 0 }}>
        Trainer notes
      </h2>
      {notes.length === 0 ? (
        <p>No notes yet. Notes from your trainer will show here.</p>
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

/**
 * On mount, before the first paint, focuses the control this screen was left from and scrolls it into view, so the way
 * back lands where the user was. Nothing happens when `find` returns none.
 */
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
  /** The slot to focus, by index, when coming back from its preview. */
  focus: number | undefined;
  onPreview: (letter: SessionLetter, slot: number) => void;
  onProgress: () => void;
};

export const Week = ({ history, session, notes, focus, onPreview, onProgress }: Props) => {
  useRefreshOnShow();
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  useReturnFocus(() => (focus === undefined ? null : list.current?.querySelectorAll("button")[focus]));
  const now = today();
  const slots = weekSlots(history, DEFAULT_WEEK, now);
  const done = slots.filter((s) => s.status === "done").length;
  const minimum = weekMinimum(DEFAULT_WEEK);
  const day: Today = history.some((s) => s.date === now) ? "done" : isTrainingDay(DEFAULT_WEEK, now) ? "training" : "rest";
  const start = todaysStart(history, activePlan, DEFAULT_WEEK, now);
  return (
    <>
      <AppBar meta={weekRange(now)} session={session} />
      <main className="main">
        <div className="pair">
          <h1>{TITLE[day]}</h1>
          <div className="sub">
            {DAYS[weekday(now)]} · {done} done · minimum {minimum}
          </div>
        </div>
        {weekNudge(history, DEFAULT_WEEK, now) && (
          <p className="notice" role="status">
            Every training day left counts toward {minimum} session{minimum === 1 ? "" : "s"}.
          </p>
        )}
        <section className="week" aria-labelledby={`${id}-week`}>
          <div className="section-head">
            <h2 className="big-lab" id={`${id}-week`}>
              This week
            </h2>
            <button className="text-btn" type="button" onClick={onProgress}>
              Progress
              <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path d="m3.8 2 3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <ol className="slots" ref={list}>
            {slots.map((slot, i) => (
              <li className="slot" data-state={slot.status} key={i}>
                <button className="slot-btn" type="button" aria-label={`Session ${slot.letter}, ${statusOf(slot)}, preview`} onClick={() => onPreview(slot.letter, i)}>
                  <span className="slot-top">
                    <span className="slot-letter">{slot.letter}</span>
                    <svg className="slot-chev" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                      <path d="m3.8 2 3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  {/* A space, so the letter and the status read as two words, as in the label. */}{" "}
                  <span className="slot-status">
                    {slot.status === "done" && (
                      <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
                        <path d="m2 5.3 2 2 4-4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                    <span>{statusOf(slot)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </section>
        {start.kind === "start" && (
          <button className={start.anyway ? "tbtn block" : "log-btn"} type="button" onClick={session.startNext}>
            {start.anyway ? "Start workout anyway" : "Start workout"} · {start.letter}
          </button>
        )}
        {start.kind === "refused" && (
          <p className="notice" data-tone="error" role="alert">
            {start.message}
          </p>
        )}
        <TrainerNotes notes={start.kind === "refused" ? [] : notesFor(notes, start.letter, now)} />
      </main>
    </>
  );
};

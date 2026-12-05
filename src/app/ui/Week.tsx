import { useEffect, useId, useReducer } from "react";
import { nextSession } from "../../engine/prescribe.ts";
import type { CalendarDate, LoggedSession, SessionLetter } from "../../engine/types.ts";
import { DEFAULT_WEEK, isTrainingDay, weekday, weekEnd, weekMinimum, weekNudge, weekSlots, weekStart, type Slot, type Weekday } from "../../plan/week.ts";
import { today } from "../today.ts";
import { notesFor, type TrainerNote } from "../trainer-notes.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { activePlan } from "./useSession.ts";

// Fixed English names rather than the device locale, so dates read the same everywhere.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAYS: Readonly<Record<Weekday, string>> = { 0: "Sunday", 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday" };

const month = (date: CalendarDate): string => MONTHS[Number(date.slice(5, 7)) - 1]!;
const dayOfMonth = (date: CalendarDate): number => Number(date.slice(8, 10));

/** "Jan 4 – 10", or "Jan 28 – Feb 3" when the week crosses a month. */
const weekRange = (date: CalendarDate): string => {
  const [start, end] = [weekStart(date), weekEnd(date)];
  return `${month(start)} ${dayOfMonth(start)} – ${month(end) === month(start) ? "" : `${month(end)} `}${dayOfMonth(end)}`;
};

/** "Jan 6": the local day a note was written. */
const noteDay = (iso: string): string => {
  const d = new Date(iso);
  return `${MONTHS[d.getMonth()]!} ${d.getDate()}`;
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
                {noteDay(note.createdAt)}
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

const useRefreshOnShow = () => {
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

/** The next letter, or why the engine refuses the history, say after the device clock moved back past a session. */
const prescribable = (
  history: readonly LoggedSession[],
  now: CalendarDate,
): { readonly ok: true; readonly letter: SessionLetter } | { readonly ok: false; readonly message: string } => {
  try {
    return { ok: true, letter: nextSession(history, activePlan, now).letter };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
};

export const Week = ({ history, session, notes }: { history: readonly LoggedSession[]; session: SessionApi; notes: readonly TrainerNote[] }) => {
  useRefreshOnShow();
  const id = useId();
  const now = today();
  const slots = weekSlots(history, DEFAULT_WEEK, now);
  const done = slots.filter((s) => s.status === "done").length;
  const minimum = weekMinimum(DEFAULT_WEEK);
  const day: Today = history.some((s) => s.date === now) ? "done" : isTrainingDay(DEFAULT_WEEK, now) ? "training" : "rest";
  const next = prescribable(history, now);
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
          <h2 className="big-lab" id={`${id}-week`}>
            This week
          </h2>
          <ol className="slots">
            {slots.map((slot, i) => (
              <li className="slot" data-state={slot.status} key={i}>
                <span className="slot-letter">
                  <span className="sr">Session </span>
                  {slot.letter}
                  <span className="sr">, </span>
                </span>
                <span className="slot-status">
                  {slot.status === "done" && (
                    <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
                      <path d="m2 5.3 2 2 4-4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                  <span>{statusOf(slot)}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
        {next.ok && activePlan.days[next.letter].blocks.length > 0 ? (
          <button className={day === "training" ? "log-btn" : "tbtn block"} type="button" onClick={session.startNext}>
            {day === "training" ? "Start workout" : "Start workout anyway"} · {next.letter}
          </button>
        ) : next.ok ? null : (
          <p className="notice" data-tone="error" role="alert">
            {next.message}
          </p>
        )}
        <TrainerNotes notes={next.ok ? notesFor(notes, next.letter, now) : []} />
      </main>
    </>
  );
};

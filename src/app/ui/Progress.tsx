import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { CalendarDate, ExerciseId, LoggedSession } from "../../engine/types.ts";
import { weekMinimum, type WeekSettings } from "../../plan/week.ts";
import type { SheetSession } from "../history-sync.ts";
import {
  change,
  liftTrends,
  reviewItems,
  reviewLog,
  series,
  weekCounts,
  type LiftTrend,
  type ProgressView,
  type ReviewEntry,
  type ReviewItem,
  type TopSet,
} from "../progress.ts";
import type { Auth } from "../server.ts";
import { sessionRows, sheetLifts, type SessionRow } from "../sessions.ts";
import type { SyncStatus } from "../sync.ts";
import { today } from "../today.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { dayIn, dayOfMonth, kg, localDay, month, plural, shortDate } from "./format.ts";
import { useReturnFocus } from "./Week.tsx";

type Props = {
  readonly history: readonly LoggedSession[];
  /** The spreadsheet sessions stored here: shown with the history, never prescribed from. */
  readonly sheets: readonly SheetSession[];
  readonly session: SessionApi;
  readonly auth: Auth;
  /** How the last read of the server's history went. */
  readonly status: SyncStatus;
  readonly onRetry: () => void;
  /** GET /api/progress under this sign-in: off, loading, failed, or the answer that landed. */
  readonly progress: ProgressView;
  readonly returnSession: string | undefined;
  readonly onBack: () => void;
  readonly onSession: (key: string) => void;
};

/**
 * Read-only. Lifts, sessions per week and the sessions list come from the history on this device and the spreadsheet
 * sessions read from the server, so they work offline and signed out. The line under the title says where that history
 * stands, so an empty list always comes with its reason. The trainer review and check-ins come from the server and sit
 * below them, so a late answer moves nothing above.
 */
export const Progress = ({ history, sheets, session, auth, status, onRetry, progress, returnSession, onBack, onSession }: Props) => {
  const checkins = progress.kind === "loaded" ? progress.progress.checkins : [];
  const bodyweight = series(checkins, "bodyweightKg");
  const sleep = series(checkins, "sleepHours");
  // A move the app does not know keeps the name the spreadsheet gave it.
  const sheetNames = new Map(sheets.flatMap((s) => s.exercises.flatMap((e) => (e.exerciseId ? [[e.exerciseId, e.name] as const] : []))));
  const nameOf: NameOf = (id) => {
    const name = session.nameOf(id);
    return name === id ? (sheetNames.get(id) ?? name) : name;
  };
  const dated = [...history, ...sheets];
  return (
    <>
      <AppBar meta="progress" session={session} back={onBack} />
      <main className="main">
        <div className="title">
          <h1>Progress</h1>
          <HistoryLine auth={auth} status={status} total={dated.length} sheets={sheets.length} signIn={session.signIn} onRetry={onRetry} />
        </div>
        <Lifts trends={liftTrends([...history, ...sheets.map(sheetLifts)])} nameOf={nameOf} />
        <Weeks dated={dated} week={session.week} />
        <Sessions rows={sessionRows(history, sheets)} returnSession={returnSession} onOpen={onSession} />
        <Review auth={auth} view={progress} />
        {bodyweight.length > 0 && <Measure title="Bodyweight" unit="kg" points={bodyweight} />}
        {sleep.length > 0 && <Measure title="Sleep" unit="h" points={sleep} />}
      </main>
    </>
  );
};

type Line = { readonly text: string; readonly action?: { readonly label: string; readonly run: () => void } | undefined };

const LOADING: Line = { text: "Loading your history…" };

/** What the history line says: never a bare count of 0 without why. */
const historyLine = (auth: Auth, status: SyncStatus, total: number, sheets: number, signIn: (() => void) | null, onRetry: () => void): Line => {
  switch (auth.kind) {
    case "checking":
      return LOADING;
    case "local":
      return { text: `${plural(total, "session")} on this device` };
    case "signed-out":
      return { text: "Signed out. Sign in to load your history.", action: signIn ? { label: "Sign in", run: signIn } : undefined };
  }
  switch (status.kind) {
    case "ok":
      return {
        text: total === 0 ? "No sessions yet. Your history is up to date." : `${plural(total, "session")}${sheets > 0 ? ` · ${sheets} from your spreadsheet` : ""}`,
      };
    case "failed":
      return { text: "Couldn’t load your history.", action: { label: "Retry", run: onRetry } };
    case "offline":
      return { text: "Offline. Showing what’s on this device." };
    case "idle":
    case "loading":
    case "signed-out":
      return LOADING;
  }
};

/** One line that keeps its height, a button's, whatever it says, so nothing below moves when the history lands. */
const HistoryLine = ({
  auth,
  status,
  total,
  sheets,
  signIn,
  onRetry,
}: {
  auth: Auth;
  status: SyncStatus;
  total: number;
  sheets: number;
  signIn: (() => void) | null;
  onRetry: () => void;
}) => {
  const { text, action } = historyLine(auth, status, total, sheets, signIn, onRetry);
  const line = useRef<HTMLParagraphElement>(null);
  return (
    <div className="history-line">
      <p role="status" tabIndex={-1} ref={line}>
        {text}
      </p>
      {action && (
        <button
          className="text-btn"
          type="button"
          onClick={() => {
            // The button leaves once the action starts, so focus waits on the line that says how it went.
            line.current?.focus();
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
};

const setWords = (set: Pick<TopSet, "weight" | "reps">): string => `${kg(set.weight)} kg for ${set.reps} rep${set.reps === 1 ? "" : "s"}`;

/** "82.5 × 6" on screen, "82.5 kg for 6 reps" to a screen reader. */
const SetText = ({ set }: { set: Pick<TopSet, "weight" | "reps"> }) => (
  <>
    <span aria-hidden="true">
      {kg(set.weight)} × {set.reps}
    </span>
    <span className="sr">{setWords(set)}</span>
  </>
);

const changeLine = (trend: LiftTrend): string => {
  const c = change(trend);
  if (!c) return "first session";
  if (c.weight !== 0) return `${c.weight > 0 ? "+" : "−"}${kg(Math.abs(c.weight))} kg`;
  if (c.reps === 0) return "same as last time";
  const reps = Math.abs(c.reps);
  return `same weight, ${c.reps > 0 ? "+" : "−"}${reps} rep${reps === 1 ? "" : "s"}`;
};

/**
 * Native radios, so arrow keys move between lifts. The selected lift opens under its row. Picking a lift below the open
 * one closes the detail above it, so the page scrolls back by what the row moved, at once. The row stays where it was as
 * far as the page can scroll back. Near the top it moves up by the rest, and stays on screen.
 */
type NameOf = SessionApi["nameOf"];

const Lifts = ({ trends, nameOf }: { trends: readonly LiftTrend[]; nameOf: NameOf }) => {
  const id = useId();
  const [picked, setPicked] = useState<ExerciseId | null>(null);
  const selected = trends.find((t) => t.exerciseId === picked) ?? trends[0];
  const anchor = useRef<{ readonly row: Element; readonly top: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { row, top } = anchor.current;
    anchor.current = null;
    window.scrollBy({ top: row.getBoundingClientRect().top - top, behavior: "instant" });
  }, [picked]);
  return (
    <section className="card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Lifts
      </h2>
      {selected ? (
        <fieldset className="lifts">
          <legend className="sr">Lift</legend>
          {trends.map((t) => (
            <Fragment key={t.exerciseId}>
              <label className="lift">
                <input
                  type="radio"
                  name={id}
                  aria-label={`${nameOf(t.exerciseId)}, latest ${setWords(t.latest)}`}
                  checked={t === selected}
                  onChange={(e) => {
                    const row = e.currentTarget.parentElement!;
                    anchor.current = { row, top: row.getBoundingClientRect().top };
                    setPicked(t.exerciseId);
                  }}
                />
                <span className="lift-dot" aria-hidden="true" />
                <span className="lift-name" aria-hidden="true">
                  {nameOf(t.exerciseId)}
                </span>
                <span className="last" aria-hidden="true">
                  {kg(t.latest.weight)} × {t.latest.reps}
                </span>
              </label>
              {t === selected && <LiftDetail trend={t} nameOf={nameOf} />}
            </Fragment>
          ))}
        </fieldset>
      ) : (
        <p className="card-empty">No lifts logged yet. Finish a workout and its top sets show here.</p>
      )}
    </section>
  );
};

const LiftDetail = ({ trend, nameOf }: { trend: LiftTrend; nameOf: NameOf }) => {
  const { latest, best } = trend;
  return (
    <div className="lift-detail">
      <p className="figure">
        <SetText set={latest} />
      </p>
      <p className="figure-sub">
        {shortDate(latest.date)} · {changeLine(trend)}
      </p>
      <Sparkline
        points={trend.points.slice(-12).map((p) => ({ ...p, value: p.weight }))}
        label={`${nameOf(trend.exerciseId)}, top set per session`}
        columns={[
          ["Weight (kg)", (p) => kg(p.weight)],
          ["Reps", (p) => String(p.reps)],
        ]}
      />
      <p className="last">
        Best {kg(best.weight)} × {best.reps} · {shortDate(best.date)}
      </p>
    </div>
  );
};

/** Sunday to Saturday, the last 8 weeks. Neutral on purpose: a short week is a fact, not a failure. */
const Weeks = ({ dated, week }: { dated: readonly { readonly date: CalendarDate }[]; week: WeekSettings }) => {
  const id = useId();
  const weeks = weekCounts(dated, today());
  const minimum = weekMinimum(week);
  const scale = Math.max(week.slotsPerWeek, ...weeks.map((w) => w.count));
  return (
    <section className="card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Sessions per week
      </h2>
      {dated.length === 0 ? (
        <p className="weeks-empty">No sessions yet.</p>
      ) : (
        <ol className="weeks" aria-label="Last 8 weeks" style={{ "--scale": scale, "--min": minimum } as CSSProperties}>
          {weeks.map((w) => (
            <li key={w.start} data-current={w.current || undefined} style={{ "--n": w.count } as CSSProperties}>
              <span className="wk-count" aria-hidden="true">
                {w.count}
              </span>
              <span className="wk-bar" aria-hidden="true" />
              <span className="wk-day" aria-hidden="true">
                <span>{w.current ? "this" : month(w.start)}</span>
                <span>{w.current ? "week" : dayOfMonth(w.start)}</span>
              </span>
              <span className="sr">
                {w.current ? `This week, from ${shortDate(w.start)}` : `Week of ${shortDate(w.start)}`}: {w.count} session{w.count === 1 ? "" : "s"}
                {w.current ? " so far" : ""}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="weeks-note">
        {week.slotsPerWeek} slots a week. {minimum} is a full week.
      </p>
    </section>
  );
};

const SESSIONS_SHOWN = 10;

const rowName = (row: SessionRow) => (row.letter ? `Session ${row.letter}` : "Session");

const Sessions = ({ rows, returnSession, onOpen }: { rows: readonly SessionRow[]; returnSession: string | undefined; onOpen: (key: string) => void }) => {
  const id = useId();
  const focused = returnSession === undefined ? -1 : rows.findIndex((row) => row.key === returnSession);
  const [all, setAll] = useState(focused >= SESSIONS_SHOWN);
  const list = useRef<HTMLOListElement>(null);
  const revealed = useRef(false);
  useReturnFocus(() => (focused < 0 ? null : list.current?.querySelectorAll("button")[focused]));
  useEffect(() => {
    if (!revealed.current) return;
    revealed.current = false;
    list.current?.querySelectorAll("button")[SESSIONS_SHOWN]?.focus();
  }, [all]);
  const now = today();
  return (
    <section className="card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Sessions
      </h2>
      {rows.length === 0 ? (
        <p className="card-empty">No sessions logged yet. Finish a workout and it shows here, set by set.</p>
      ) : (
        <>
          <ol className="history" ref={list}>
            {(all ? rows : rows.slice(0, SESSIONS_SHOWN)).map((row) => (
              <li key={row.key}>
                <button
                  className="history-row"
                  type="button"
                  aria-label={`${dayIn(row.date, now)}, ${rowName(row)}${row.sheet ? ", Spreadsheet" : ""}, ${plural(row.sets, "set")}`}
                  onClick={(e) => e.detail <= 1 && onOpen(row.key)}
                >
                  <span className="history-date">{dayIn(row.date, now)}</span>{" "}
                  <span>
                    {rowName(row)}
                    {row.sheet && <span className="history-src"> Spreadsheet</span>}
                  </span>{" "}
                  <span className="last">{plural(row.sets, "set")}</span>
                  <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <path d="m3.8 2 3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </li>
            ))}
          </ol>
          {!all && rows.length > SESSIONS_SHOWN && (
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                revealed.current = true;
                setAll(true);
              }}
            >
              Show all {rows.length} sessions
            </button>
          )}
        </>
      )}
    </section>
  );
};

const WHO: Readonly<Record<ReviewEntry["author"], string>> = { app: "App", trainer: "Trainer", snir: "You" };

const kicker = (entry: ReviewEntry): string =>
  entry.kind === "week-note"
    ? `Week of ${shortDate(entry.weekStart)} · ${WHO[entry.author]}`
    : `Plan ${entry.status}${entry.effectiveWeek ? ` from ${shortDate(entry.effectiveWeek)}` : ""} · ${WHO[entry.author]}${entry.current ? " · current" : ""}`;

/**
 * The line the review shows in place of entries. Sign in is in the menu only when signed out: with no server, or none
 * reachable, there is nothing to sign in to.
 */
const reviewLine = (auth: Auth, view: ProgressView): string => {
  switch (view.kind) {
    case "off":
      return auth.kind === "signed-out" ? "Sign in to see your trainer’s review." : "Your trainer’s review shows here when you’re signed in and online.";
    case "loading":
      return "Loading your trainer’s review…";
    case "failed":
      return "The review could not load. It tries again when you reopen Progress or come back online.";
    case "loaded":
      return "No review yet. When your trainer writes a week note or changes the plan, it shows here.";
  }
};

type Revision = Extract<ReviewEntry, { kind: "revision" }>;

/** "Proposed Dec 4 · Trainer · accepted, active from Dec 6": the current plan and the proposal it was accepted from. */
const acceptedLine = ({ active, proposal }: { active: Revision; proposal: Revision }): string =>
  `Proposed ${localDay(proposal.at)} · ${WHO[proposal.author]} · accepted${active.effectiveWeek ? `, active from ${shortDate(active.effectiveWeek)}` : ""}`;

const itemKey = (item: ReviewItem) => (item.kind === "accepted" ? `accepted:${item.active.id}` : `${item.entry.kind}:${item.entry.id}`);

/**
 * Plain text with its line breaks: React escapes it, so markup shows as written. The current plan's text shows once, at the
 * top: a revision with the same text is a line without it (reviewItems).
 */
const Review = ({ auth, view }: { auth: Auth; view: ProgressView }) => {
  const id = useId();
  const { current, items } = reviewItems(view.kind === "loaded" ? reviewLog(view.progress) : []);
  return (
    <section className="card note-card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        Trainer review
      </h2>
      {items.length === 0 ? (
        <p className="card-empty" role="status">
          {reviewLine(auth, view)}
        </p>
      ) : (
        <>
          {current !== null && (
            <div className="plan-now">
              <h3 className="kicker">Current plan</h3>
              <p>{current}</p>
            </div>
          )}
          <ul className="notes review">
            {items.map((item) => {
              const at = item.kind === "accepted" ? item.active.at : item.entry.at;
              return (
                <li key={itemKey(item)}>
                  <div className="review-head">
                    <span className="kicker">{item.kind === "accepted" ? acceptedLine(item) : kicker(item.entry)}</span>
                    <time className="last" dateTime={at}>
                      {localDay(at)}
                    </time>
                  </div>
                  {item.kind === "entry" && !item.repeat && <p>{item.entry.kind === "week-note" ? item.entry.body : item.entry.reason}</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
};

type Point = { readonly date: CalendarDate; readonly value: number };

/** Display only: nothing in the app writes check-ins yet. */
const Measure = ({ title, unit, points }: { title: string; unit: string; points: readonly Point[] }) => {
  const id = useId();
  const latest = points.at(-1)!;
  return (
    <section className="card" aria-labelledby={id}>
      <h2 className="card-head" id={id}>
        {title}
      </h2>
      <p className="figure">
        {kg(latest.value)}
        <span className="unit"> {unit}</span>
      </p>
      <p className="figure-sub">{shortDate(latest.date)}</p>
      <Sparkline points={points} label={`${title} by day`} columns={[[`${title} (${unit})`, (p) => kg(p.value)]]} />
    </section>
  );
};

const W = 300;
const H = 56;
const PAD = 6;

/**
 * A line through the points, oldest to newest, with a dot on the latest. The SVG is decoration with a fixed height, so
 * nothing moves when it draws; the table under it is its text alternative.
 */
const Sparkline = <P extends Point>({ points, label, columns }: { points: readonly P[]; label: string; columns: readonly (readonly [string, (p: P) => string])[] }) => {
  const values = points.map((p) => p.value);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const x = (i: number) => (points.length === 1 ? W : (i / (points.length - 1)) * W);
  const y = (v: number) => (hi === lo ? H / 2 : PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD));
  const coords = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`);
  return (
    <>
      <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {points.length > 1 && <polyline className="spark-line" points={coords.join(" ")} vectorEffect="non-scaling-stroke" />}
        {/* A zero-length segment with round caps: a dot that stays round when the SVG stretches. */}
        <path className="spark-end" d={`M${coords.at(-1)}h0`} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="sr">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              {columns.map(([heading]) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={i}>
                <td>{shortDate(p.date)}</td>
                {columns.map(([heading, cell]) => (
                  <td key={heading}>{cell(p)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};

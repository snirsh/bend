import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ExerciseId, LoggedSession, LoggedSet, PrescribedExercise, SessionLetter } from "../../engine/types.ts";
import { sessionKey } from "../backup.ts";
import { movementCues } from "../cues.ts";
import { devFixtureCues, type Cue } from "../dev-fixture.ts";
import type { Loop, LoopView } from "../loop/play.ts";
import { COOLDOWN_MS, REST_MS, pause, resume, skip, start, type TimerView } from "../timer.ts";
import { notesFor, type TrainerNote } from "../trainer-notes.ts";
import { upNext, type InProgress, type SetSlot } from "../workout.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { kg } from "./format.ts";
import { Preview } from "./Preview.tsx";
import { Progress } from "./Progress.tsx";
import { SessionDetail } from "./SessionDetail.tsx";
import { SetStage } from "./SetStage.tsx";
import { SignIn } from "./SignIn.tsx";
import { useAuth } from "./useAuth.ts";
import { useProgress } from "./useProgress.ts";
import { nameOf, useSession } from "./useSession.ts";
import { useSync } from "./useSync.ts";
import { useTimers, type TimerAction } from "./useTimers.ts";
import { useTrainerNotes } from "./useTrainerNotes.ts";
import { TrainerNotes, Week } from "./Week.tsx";

const cueFor = (id: ExerciseId, name: string): Cue => {
  const cues = import.meta.env.DEV ? devFixtureCues : undefined;
  return cues?.[id] ?? { label: name, tag: name.split(" ")[0] ?? name, cue: movementCues.get(id)?.points[0] ?? "", hint: "" };
};

const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * A swapped screen takes the focused control with it. Unless the new screen placed focus itself (the weight
 * field), focus goes to its heading, so keyboard and screen reader users land at the top of what changed.
 */
const useHeadingFocus = (screen: string) => {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (document.activeElement && document.activeElement !== document.body) return;
    const heading = document.querySelector<HTMLElement>("main h1, main h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [screen]);
};

const CARRY_MS = 500;
const CARRY_PX = 30;
const MOUSE_EVENTS = ["mousedown", "mouseup"] as const;

/**
 * The second tap of a double tap belongs to the screen the first tap left. When the screen swapped since the last press,
 * a press within the double-tap time and distance of it lands on whatever took the old control's place, so the whole
 * press is dropped, from pointerdown to click, before any control sees it. Pointer events carry no click count, and
 * controls such as the weight steppers act on pointerdown, so the press is told by where it starts and how soon after
 * the last release, which is where the browser counts a double tap from. A click with no pointer behind it (keyboard or
 * assistive technology) is never dropped, and a press that ends without a click, such as a scroll, ends the drop.
 */
const useDropCarriedTap = (screen: string) => {
  const swaps = useRef(0);
  useLayoutEffect(() => {
    swaps.current += 1;
  }, [screen]);
  useEffect(() => {
    let last = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0, swaps: 0 };
    let carried = false;
    const drop = (e: Event) => {
      if (!carried) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const press = (e: PointerEvent) => {
      carried = swaps.current !== last.swaps && e.timeStamp - last.at < CARRY_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < CARRY_PX;
      if (!carried) last = { at: e.timeStamp, x: e.clientX, y: e.clientY, swaps: swaps.current };
      drop(e);
    };
    const release = (e: PointerEvent) => {
      if (!carried) last = { ...last, at: e.timeStamp };
      drop(e);
    };
    const cancel = () => {
      carried = false;
    };
    const click = (e: MouseEvent) => {
      if (e.detail > 0) drop(e);
      carried = false;
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", cancel, true);
    for (const type of MOUSE_EVENTS) window.addEventListener(type, drop, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", cancel, true);
      for (const type of MOUSE_EVENTS) window.removeEventListener(type, drop, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", cancel, true);
    };
  }, []);
};

type View =
  | { readonly kind: "week"; readonly returnSlot?: number }
  | { readonly kind: "preview"; readonly letter: SessionLetter; readonly slot: number }
  | { readonly kind: "progress"; readonly returnSession?: string }
  | { readonly kind: "session"; readonly key: string };

export const App = () => {
  const timers = useTimers();
  const base = useSession();
  const { auth, setAuth, signOut, signingOut, signOutError, expire, signingIn, defer, offerSignIn } = useAuth();
  const { synced, sync } = useSync(base.store, auth, () => expire(base.phase.kind === "week"));
  const notes = useTrainerNotes(auth);
  const [view, setView] = useState<View>({ kind: "week" });
  const session: SessionApi = {
    ...base,
    signOut: auth.kind === "signed-in" ? { run: signOut, pending: signingOut, error: signOutError } : null,
    signIn: offerSignIn,
    // Every way of finishing stops the rest, starts the cooldown and sends the session.
    finish: async () => {
      const saved = await base.finish();
      if (saved) {
        timers.act("rest", skip);
        timers.act("cooldown", start);
        sync();
      }
      return saved;
    },
    importFile: async (file) => {
      const result = await base.importFile(file);
      if (result.ok) sync();
      return result;
    },
  };
  const { phase } = session;

  const signInShown = auth.kind === "signed-out" && signingIn && phase.kind === "week";
  // Setup and sign-in are separate screens for focus: a 409 swaps one for the other.
  const progressVisit = phase.kind === "week" && (view.kind === "progress" || view.kind === "session");
  const progress = useProgress(auth, progressVisit);
  const screen = auth.kind === "signed-out" && signInShown ? (auth.registered ? "sign-in" : "setup") : phase.kind === "week" ? view.kind : phase.kind;
  useHeadingFocus(screen);
  useDropCarriedTap(screen);
  // A way back focuses the control it came from once. Any screen in between, such as a workout or sign-in, drops it.
  useEffect(() => {
    if (screen === view.kind) return;
    if ((view.kind === "week" && view.returnSlot !== undefined) || (view.kind === "progress" && view.returnSession !== undefined)) setView({ kind: view.kind });
  }, [screen, view]);

  // Storage opens in milliseconds. Painting nothing until then keeps the first paint
  // the real layout, so nothing shifts when the workout arrives.
  if (phase.kind === "loading") return null;

  return (
    <div className="app">
      {/* Sign-in takes over only the home screen, so a workout in progress always resumes straight to its set. */}
      {auth.kind === "signed-out" && signInShown ? (
        <SignIn registered={auth.registered} onAuth={setAuth} onContinue={defer} />
      ) : (
        <>
          {phase.kind === "week" && view.kind === "week" && (
            <Week
              history={phase.history}
              session={session}
              notes={notes}
              returnSlot={view.returnSlot}
              onPreview={(letter, slot) => setView({ kind: "preview", letter, slot })}
              onProgress={() => setView({ kind: "progress" })}
            />
          )}
          {phase.kind === "week" && view.kind === "preview" && (
            <Preview
              history={phase.history}
              session={session}
              notes={notes}
              letter={view.letter}
              onBack={() => setView({ kind: "week", returnSlot: view.slot })}
              onStart={() => {
                setView({ kind: "week" });
                session.startNext();
              }}
            />
          )}
          {phase.kind === "week" && view.kind === "progress" && (
            <Progress
              history={phase.history}
              session={session}
              auth={auth}
              progress={progress}
              returnSession={view.returnSession}
              onBack={() => setView({ kind: "week" })}
              onSession={(key) => setView({ kind: "session", key })}
            />
          )}
          {phase.kind === "week" && view.kind === "session" && (
            <SessionDetail history={phase.history} session={session} sessionKey={view.key} onBack={() => setView({ kind: "progress", returnSession: view.key })} />
          )}
          {phase.kind === "active" && (
            <Active
              workout={phase.workout}
              history={phase.history}
              session={session}
              timers={timers}
              notes={notes}
              onLog={(set) => {
                void session.log(set).then((saved) => saved && timers.act("rest", start));
              }}
            />
          )}
          {session.saveError && (
            <p className="notice save-error" data-tone="error" role="alert">
              {session.saveError}
            </p>
          )}
          {phase.kind === "finished" && <Finished logged={phase.session} synced={synced.has(sessionKey(phase.session))} session={session} timers={timers} />}
          {phase.kind === "failed" && (
            <>
              <AppBar meta="could not open storage" session={session} />
              <main className="main">
                <p className="notice" data-tone="error" role="alert">
                  {phase.message}
                </p>
              </main>
            </>
          )}
        </>
      )}
      <footer className="credit">
        <a href="https://snirsh.codes">made by Snir Sharristh</a>
      </footer>
    </div>
  );
};

type TimersApi = ReturnType<typeof useTimers>;

/** Superset number among the day's superset blocks, for "superset 2 of 5". */
const blockMeta = (workout: InProgress, slot: SetSlot | undefined): string => {
  const supersets = new Set(workout.order.filter((o) => isSuperset(workout, o.block)).map((o) => o.block));
  if (!slot) return "all sets logged";
  if (!supersets.has(slot.block)) return `straight sets · block ${slot.block + 1} of ${new Set(workout.order.map((o) => o.block)).size}`;
  const n = [...supersets].sort((a, b) => a - b).indexOf(slot.block) + 1;
  return `superset ${n} of ${supersets.size}`;
};

const isSuperset = (workout: InProgress, block: number) => new Set(workout.order.filter((o) => o.block === block).map((o) => o.exerciseId)).size > 1;

const Active = ({
  workout,
  history,
  session,
  timers,
  notes,
  onLog,
}: {
  workout: InProgress;
  history: readonly LoggedSession[];
  session: SessionApi;
  timers: TimersApi;
  notes: readonly TrainerNote[];
  onLog: (set: LoggedSet) => void;
}) => {
  const next = upNext(workout, history);
  const slot = next?.slot;
  const { letter, mode, date } = workout.prescription;
  const forToday = notesFor(notes, letter, date);
  const blockSlots = slot ? workout.order.filter((o) => o.block === slot.block) : [];
  const blockIds = [...new Set(blockSlots.map((o) => o.exerciseId))];
  const pairTitle = blockIds.map((id) => cueFor(id, nameOf(id)).label).join(" + ");
  const resting = timers.views.rest.kind === "running" && !timers.views.rest.done;
  const current = next ? cueFor(next.exercise.exerciseId, next.exercise.name) : null;
  const sub = !current
    ? ""
    : blockIds.length > 1
      ? `Antagonist pair · ${resting ? `resting, then ${current.label.toLowerCase()}` : `${current.label.toLowerCase()} next`}`
      : `Straight sets · ${next?.exercise.name ?? ""}`;
  return (
    <>
      <AppBar
        meta={`session ${letter}${mode === "normal" ? "" : ` · ${mode}`} · ${blockMeta(workout, slot)}`}
        session={session}
        back={workout.logged.length === 0 ? session.home : undefined}
      />
      <main className="main">
        {next && current ? (
          <>
            <div className="pair">
              <h1>{pairTitle}</h1>
              <div className="sub">{sub}</div>
            </div>
            <LoopAndCue exercise={next.exercise} cue={current} />
            <SetStage key={`${workout.logged.length}:${JSON.stringify(next)}`} next={next} label={current.label} mode={mode} onLog={onLog} saving={session.saving} />
          </>
        ) : (
          <section className="now done-card" aria-labelledby="all-logged">
            <span className="kicker">Session {letter}</span>
            <div className="now-title">
              <h2 id="all-logged">All sets logged</h2>
            </div>
            <p>Save the session, then cool down.</p>
            <button className="log-btn" type="button" onClick={() => void session.finish()}>
              Finish session
            </button>
          </section>
        )}
        <Ticker workout={workout} next={next ? { weight: next.weight, reps: next.reps } : null} />
        <RoughNight checked={workout.tags.includes("rough-night")} onChange={session.roughNight} />
        <TimerCards timers={timers} />
        {/* Last, so notes that arrive late shift nothing above them: the set and Log set stay put. */}
        {forToday.length > 0 && <TrainerNotes notes={forToday} />}
      </main>
    </>
  );
};

/** Move files by id, raw JSON until play.ts parses them. Only the loaders are in the critical JS; each file is its own lazy chunk. */
const moveFiles = import.meta.glob<{ default: unknown }>("../../moves/*.json");

/**
 * The slot shows the poster, then plays the move's loop once the screen is idle. Under reduced
 * motion, or once paused, it shows the key pose and steps through the move's labelled poses.
 */
const LoopSlot = ({ id, label }: { id: ExerciseId; label: string }) => {
  const stage = useRef<HTMLDivElement>(null);
  const loop = useRef<Loop>(undefined);
  const [view, setView] = useState<LoopView | null>(null);
  const load = moveFiles[`../../moves/${id}.json`];
  useEffect(() => {
    const el = stage.current;
    if (!el || !load) return;
    let cancelled = false;
    const start = () =>
      void Promise.all([import("../loop/play.ts"), load()])
        .then(([mod, file]) => {
          if (!cancelled) loop.current = mod.play(el, file.default, id, setView);
        })
        // An invalid move file, or offline with a stale cache: the poster stays, which is a fine still.
        .catch((error: unknown) => console.warn(`bend: no movement loop for ${id}, showing its poster.`, error));
    const idle = "requestIdleCallback" in window;
    const handle = idle ? requestIdleCallback(start, { timeout: 1500 }) : window.setTimeout(start, 300);
    return () => {
      cancelled = true;
      (idle ? cancelIdleCallback : clearTimeout)(handle);
      loop.current?.stop();
    };
  }, [id, load]);
  const name = label.toLowerCase();
  return (
    // role="img" cannot hold controls, so the slot becomes a group once the loop has them.
    <div className="loop" role={view ? "group" : "img"} aria-label={`${label} movement loop`}>
      <div className="loop-stage" ref={stage}>
        {load ? (
          <picture>
            <source srcSet={`/moves/${id}-light.webp`} media="(prefers-color-scheme: light)" />
            <img src={`/moves/${id}-dark.webp`} alt="" width={86} height={86} decoding="async" />
          </picture>
        ) : (
          <svg viewBox="0 0 56 56" fill="none" aria-hidden="true">
            <circle cx="34" cy="10" r="4.2" stroke="currentColor" strokeWidth="1.4" />
            <path d="M32 14.6 L22 26 L16 24" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M22 26 L20 36 L12 50" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M20 36 L30 50" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M19 28 L8 22 L6 16" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M8 22 L18 20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        )}
      </div>
      {view && (
        <>
          <p className="loop-status" role="status">
            {view.kind === "still" && (
              <span>
                <span>
                  {view.step + 1} of {view.steps}
                </span>
                <span className="sr"> · </span>
                <span>{view.label}</span>
              </span>
            )}
          </p>
          <button
            className="loop-btn loop-toggle"
            type="button"
            aria-label={`${view.kind === "playing" ? "Pause" : "Play"} ${name} loop`}
            onClick={() => (view.kind === "playing" ? loop.current?.pause() : loop.current?.resume())}
          >
            {view.kind === "playing" ? <Glyph d="M3.5 2v6M6.5 2v6" /> : <Glyph d="M3.5 2.2v5.6L8 5z" solid />}
          </button>
          {view.kind === "still" && (
            <>
              <button className="loop-btn loop-prev" type="button" aria-label="Previous step" onClick={() => loop.current?.step(-1)}>
                <Glyph d="M6.2 2 3.2 5l3 3" />
              </button>
              <button className="loop-btn loop-next" type="button" aria-label="Next step" onClick={() => loop.current?.step(1)}>
                <Glyph d="m3.8 2 3 3-3 3" />
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
};

/** A loop control's 22 px disc with a 10 px stroke icon; the button around it is the 44 px hit area. */
const Glyph = ({ d, solid = false }: { d: string; solid?: boolean }) => (
  <span className="loop-glyph" aria-hidden="true">
    <svg viewBox="0 0 10 10" fill={solid ? "currentColor" : "none"}>
      <path d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>
);

const LoopAndCue = ({ exercise, cue }: { exercise: PrescribedExercise; cue: Cue }) => (
  <div className="loop-row">
    <LoopSlot key={exercise.exerciseId} id={exercise.exerciseId} label={cue.label} />
    <div className="cue">
      <div className="cue-head">
        <span className="kicker">Cue · {cue.label.toLowerCase()}</span>
        {cue.hint && (
          <Tooltip toggleable delay={300}>
            <TooltipTrigger className="info-btn" aria-label={`More about the ${exercise.name.toLowerCase()} cue`}>
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
                <path d="M8 7.2V11.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                <circle cx="8" cy="4.9" r="0.9" fill="currentColor" />
              </svg>
            </TooltipTrigger>
            <TooltipContent className="tooltip" side="bottom" align="end" sideOffset={4} collisionPadding={12}>
              {cue.hint}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <p>{cue.cue || "No cue for this move yet."}</p>
    </div>
  </div>
);

const Ticker = ({ workout, next }: { workout: InProgress; next: { weight: number | null; reps: number } | null }) => {
  const list = useRef<HTMLOListElement>(null);
  const here = workout.logged.length;

  useEffect(() => {
    const ol = list.current;
    const pill = ol?.children[here] as HTMLElement | undefined;
    if (!ol || !pill) return;
    // Keep the current set in view with one upcoming set peeking past it.
    const peek = pill.offsetWidth * 0.5;
    ol.scrollLeft = Math.max(0, pill.offsetLeft - ol.offsetLeft + pill.offsetWidth + peek - ol.clientWidth);
  }, [here]);

  return (
    <ol className="strip" ref={list} aria-label="Sets this session" tabIndex={0}>
      {workout.order.map((slot, i) => {
        const tag = `${cueFor(slot.exerciseId, nameOf(slot.exerciseId)).tag} ${slot.setIndex + 1}`;
        const done = workout.logged[i];
        if (done) {
          return (
            <li className="pill" data-state="done" key={i}>
              {tag} · {kg(done.weight)}×{done.reps} <span aria-hidden="true">&nbsp;✓</span>
              <span className="sr">, done</span>
            </li>
          );
        }
        if (i === here && next) {
          return (
            <li className="pill" data-state="here" key={i} aria-current="step">
              {tag} · {next.weight === null ? "–" : kg(next.weight)}×{next.reps}
            </li>
          );
        }
        return (
          <li className="pill" data-state="upcoming" key={i}>
            {tag}
          </li>
        );
      })}
    </ol>
  );
};

const RoughNight = ({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) => {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="switch-copy">
        <label className="name" htmlFor={id}>
          Rough night
        </label>
        <div className="hint" id={`${id}-hint`}>
          This session won’t count as a stall
        </div>
      </div>
      <Switch id={id} className="switch" checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-hint`}>
        <SwitchThumb className="switch-thumb" />
      </Switch>
    </div>
  );
};

const STATE: Record<TimerView["kind"], string> = { idle: "idle", running: "run", paused: "paused", done: "done" };

const TimerCards = ({ timers }: { timers: TimersApi }) => (
  <div className="timers">
    <TimerCard name="Rest" total={REST_MS} view={timers.views.rest} act={(a) => timers.act("rest", a)} />
    <TimerCard name="Cooldown" total={COOLDOWN_MS} view={timers.views.cooldown} act={(a) => timers.act("cooldown", a)} />
  </div>
);

const TimerCard = ({ name, total, view, act }: { name: string; total: number; view: TimerView; act: (a: TimerAction) => void }) => {
  const id = useId();
  const state = view.done ? "done" : STATE[view.kind];
  const status = view.done ? "done" : view.kind === "idle" ? "ready" : view.kind === "paused" ? "paused" : clock(total);
  return (
    <section className="timer" data-state={state} aria-labelledby={id} data-timer={name.toLowerCase()}>
      <div className="timer-kicker kicker">
        <h3 className="kicker" id={id} style={{ margin: 0 }}>
          {name}
        </h3>
        <span>{status}</span>
      </div>
      <div className="time">{clock(view.remainingMs)}</div>
      <div className="sr" role="status">
        {view.done ? `${name} done` : ""}
      </div>
      <div className="timer-actions">
        {view.kind === "running" && !view.done && (
          <>
            <button className="tbtn" type="button" onClick={() => act(pause)}>
              Pause
            </button>
            <button className="tbtn" type="button" onClick={() => act(skip)}>
              Skip
            </button>
          </>
        )}
        {view.kind === "paused" && (
          <>
            <button className="tbtn" type="button" onClick={() => act(resume)}>
              Resume
            </button>
            <button className="tbtn" type="button" onClick={() => act(skip)}>
              Skip
            </button>
          </>
        )}
        {view.kind === "idle" && (
          <button className="tbtn" type="button" onClick={() => act(start)}>
            Start
          </button>
        )}
        {view.done && (
          <>
            <button className="tbtn" type="button" onClick={() => act(start)}>
              Again
            </button>
            <button className="tbtn" type="button" onClick={() => act(skip)}>
              Clear
            </button>
          </>
        )}
      </div>
    </section>
  );
};

const Finished = ({ logged, synced, session, timers }: { logged: LoggedSession; synced: boolean; session: SessionApi; timers: TimersApi }) => {
  const sets = logged.exercises.reduce((n, e) => n + e.sets.length, 0);
  return (
    <>
      <AppBar meta={`session ${logged.letter} · finished`} session={session} back={session.home} />
      <main className="main">
        <div className="pair">
          <h1>Session {logged.letter} saved</h1>
          <div className="sub">
            {sets} set{sets === 1 ? "" : "s"} · {logged.exercises.length} move{logged.exercises.length === 1 ? "" : "s"}
            {logged.tags.includes("rough-night") ? " · rough night" : ""}
          </div>
          <p className="sub" role="status">
            {synced ? "Synced" : "Saved on this device"}
          </p>
        </div>
        <section className="now done-card" aria-labelledby="saved-list">
          <h2 className="kicker" id="saved-list" style={{ margin: 0 }}>
            Logged
          </h2>
          <ul className="saved">
            {logged.exercises.map((e) => (
              <li key={e.exerciseId}>
                <span>{nameOf(e.exerciseId)}</span>
                <span className="last">{e.sets.map((s) => `${kg(s.weight)}×${s.reps}`).join(" · ")}</span>
              </li>
            ))}
          </ul>
          <button className="log-btn" type="button" onClick={session.startNext}>
            Start next session
          </button>
          <button className="tbtn block" type="button" onClick={session.home}>
            Back to this week
          </button>
        </section>
        <TimerCards timers={timers} />
      </main>
    </>
  );
};

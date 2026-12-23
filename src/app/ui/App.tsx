import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ExerciseId, LoggedSession, LoggedSet, PrescribedExercise, SessionLetter } from "../../engine/types.ts";
import type { Screen } from "../auto-update.ts";
import { sessionKey } from "../backup.ts";
import { movementCues } from "../cues.ts";
import { devFixtureCues, type Cue } from "../dev-fixture.ts";
import { readLink, replaceLink, trainerTarget, type Link } from "../links.ts";
import type { Loop, LoopView } from "../loop/play.ts";
import { sheetKey } from "../sessions.ts";
import { nextPreview, nextTargets, type NextPreview } from "../preview.ts";
import { COOLDOWN_MS, REST_MS, pause, resume, skip, start, type TimerView } from "../timer.ts";
import { today } from "../today.ts";
import { notesFor, type TrainerNote } from "../trainer-notes.ts";
import { showsLatest } from "../trainer-plan.ts";
import { dayMoves, upNext, type InProgress, type SetSlot } from "../workout.ts";
import { AppBar, type SessionApi } from "./AppBar.tsx";
import { Target } from "./Dose.tsx";
import { kg } from "./format.ts";
import { Dots } from "./Menu.tsx";
import { Preview } from "./Preview.tsx";
import { SetStage } from "./SetStage.tsx";
import { SignIn } from "./SignIn.tsx";
import { TabBar, type Tab } from "./TabBar.tsx";
import { useAuth } from "./useAuth.ts";
import { useProgress } from "./useProgress.ts";
import { useSession } from "./useSession.ts";
import { useSpreadsheet } from "./useSpreadsheet.ts";
import { useSync } from "./useSync.ts";
import { useTimers, type TimerAction } from "./useTimers.ts";
import { useTrainerFeed } from "./useTrainerFeed.ts";
import { TrainerNotes, Week } from "./Week.tsx";

const cueFor = (id: ExerciseId, name: string): Cue => {
  const cues = import.meta.env.DEV ? devFixtureCues : undefined;
  return cues?.[id] ?? { label: name, cue: movementCues.get(id)?.points[0] ?? "", hint: "" };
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
    const active = document.activeElement;
    // A tab keeps focus while the screen swaps beside it, so the new screen's heading takes it, as after any other swap.
    if (active && active !== document.body && !active.closest(".tabbar")) return;
    // This Week's h1 is in its app bar.
    const heading = document.querySelector<HTMLElement>("h1, main h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [screen]);
};

const msUntilMidnight = (now: Date): number => {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
};

/** Renders again at local midnight while the page is in view, and when it comes back into view, so a screen left open overnight shows the new day. */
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

type HistoryScreens = typeof import("./history-screens.ts");

/**
 * Progress and session history load after the first paint, apart from the code a workout needs. The service worker
 * precaches them with the rest of the build, so they open offline too. A load that fails says so, and is tried again on the
 * next visit.
 */
const useHistoryScreens = (visit: boolean): HistoryScreens | "loading" | "failed" => {
  const [screens, setScreens] = useState<HistoryScreens | "loading" | "failed">("loading");
  const loaded = typeof screens === "object";
  useEffect(() => {
    if (loaded) return;
    let live = true;
    import("./history-screens.ts").then(
      (module) => live && setScreens(module),
      () => live && setScreens("failed"),
    );
    return () => {
      live = false;
    };
  }, [loaded, visit]);
  return screens;
};

/** Progress or a session while its code loads, or when it could not: the screen's bar, its title and what is happening. */
const HistoryWait = ({ title, state, session, onBack }: { title: "Progress" | "Session"; state: "loading" | "failed"; session: SessionApi; onBack: () => void }) => (
  <>
    <AppBar meta={title === "Progress" ? "progress" : "session history"} session={session} back={onBack} backLabel={title === "Progress" ? "This week" : "Progress"} />
    <main className="main">
      <div className="title">
        <h1>{title}</h1>
        <p className="sub" role="status">
          {state === "loading" ? "Loading…" : `${title} could not load. Go back and open it again.`}
        </p>
      </div>
    </main>
  </>
);

const CARRY_MS = 500;
const CARRY_PX = 30;
const MOUSE_EVENTS = ["mousedown", "mouseup", "click"] as const;
/** The event a sheet sends when it swaps the controls under the finger. */
export const SWAP = "bend:swap";

/**
 * The second tap of a double tap belongs to the screen the first tap left, and lands on whatever took the old control's
 * place. Mouse events carry the browser's own count, so one counted as a second or third tap is dropped when the screen
 * swapped since the last click that acted, and no focus or selection follows it. Pointer events carry no count, and the
 * weight steppers act on them, so after a swap a pointer press within 500 ms and 30 px of the last release is kept from
 * controls until a click acts. A click with no pointer behind it, from a keyboard or assistive technology, counts 0 and
 * always acts.
 */
const useDropCarriedTap = (screen: string) => {
  const swaps = useRef(0);
  useLayoutEffect(() => {
    swaps.current += 1;
  }, [screen]);
  useEffect(() => {
    // A sheet that opens, changes view or closes swaps what is under the finger as a new screen does (WorkoutSheet).
    const swapped = () => void (swaps.current += 1);
    let last = { releasedAt: Number.NEGATIVE_INFINITY, x: 0, y: 0, swaps: 0 };
    let held = false;
    let clicked = 0;
    const press = (e: PointerEvent) => {
      held = swaps.current !== last.swaps && e.timeStamp - last.releasedAt < CARRY_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < CARRY_PX;
      last = { ...last, x: e.clientX, y: e.clientY, swaps: held ? last.swaps : swaps.current };
      if (held) e.stopPropagation();
    };
    const release = (e: PointerEvent) => {
      last = { ...last, releasedAt: e.timeStamp };
      if (held) e.stopPropagation();
    };
    const mouse = (e: MouseEvent) => {
      if (e.detail > 1 && swaps.current !== clicked) {
        e.preventDefault();
        e.stopPropagation();
      } else if (e.type === "click") {
        clicked = swaps.current;
        last = { ...last, swaps: swaps.current };
      }
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener(SWAP, swapped);
    for (const type of MOUSE_EVENTS) window.addEventListener(type, mouse, true);
    return () => {
      window.removeEventListener(SWAP, swapped);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      for (const type of MOUSE_EVENTS) window.removeEventListener(type, mouse, true);
    };
  }, []);
};

type View =
  | { readonly kind: "week"; readonly target?: Link; readonly returnSlot?: number | undefined }
  | { readonly kind: "preview"; readonly letter: SessionLetter; readonly slot?: number }
  | { readonly kind: "progress"; readonly returnSession?: string }
  | { readonly kind: "session"; readonly key: string };

const tabOf = (view: View, next: NextPreview | null): Tab | null => {
  if (view.kind === "week") return "today";
  if (view.kind === "preview") return view.letter === next?.letter ? "next" : null;
  return "history";
};

export const App = ({ onScreen }: { readonly onScreen: (screen: Screen) => void }) => {
  // Every screen, and the tab bar's Up next, reads the date: render again at midnight and when the app comes back into view.
  useRefreshOnShow();
  const timers = useTimers();
  const base = useSession();
  const { auth, setAuth, signOut, signingOut, signOutError, expire, signingIn, defer, offerSignIn } = useAuth();
  const { synced, sync, status } = useSync(base.store, auth, () => expire(base.phase.kind === "week"), base.adoptHistory);
  const { notes, approvals, answer, feed, ready } = useTrainerFeed(auth, () => expire(base.phase.kind === "week"));
  const [view, show] = useState<View>({ kind: "week" });
  const [link, resolve] = useState(() => readLink(new URLSearchParams(location.search)));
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
  const screens = useHistoryScreens(progressVisit);
  const spreadsheet = useSpreadsheet(base.store, auth, progressVisit);
  const { adoptSheets } = base;
  useEffect(() => adoptSheets(spreadsheet.answer), [adoptSheets, spreadsheet.answer]);
  // Opening Progress reads the server's history again, so what it lists is never older than the visit.
  useEffect(() => {
    if (progressVisit) sync();
  }, [progressVisit, sync]);
  const screen: Screen = auth.kind === "signed-out" && signInShown ? (auth.registered ? "sign-in" : "setup") : phase.kind === "week" ? view.kind : phase.kind;
  useLayoutEffect(() => onScreen(screen), [onScreen, screen]);
  // Before paint, so This Week never shows the old plan for a frame once a workout is done.
  // Every read is recorded, whatever the screen: keyed on `feed`, a new object per read, so the same answer read again,
  // null included, writes again after a failed write. What shows changes only between workouts, before paint.
  const { active, latest, recordPlan, showLatest } = base;
  useEffect(() => {
    if (feed.activePlan !== undefined) recordPlan(feed.activePlan);
  }, [feed, recordPlan]);
  useLayoutEffect(() => {
    if (showsLatest(active, latest, screen)) showLatest();
  }, [active, latest, screen, showLatest]);
  // Up next can swap one preview for another, which is a new screen for focus and taps. Progress or a session that waits
  // for its code is a new screen again once it arrives or fails, so its heading takes focus.
  const screenKey =
    screen === "preview" && view.kind === "preview"
      ? `preview ${view.letter}`
      : (screen === "progress" || screen === "session") && typeof screens === "string"
        ? `${screen} ${screens}`
        : screen;
  useHeadingFocus(link && phase.kind === "week" && !signInShown ? "loading" : screenKey);
  useDropCarriedTap(screenKey);
  // A way back focuses the control it came from once. Any screen in between, such as a workout or sign-in, drops it.
  useEffect(() => {
    if (screen === view.kind) return;
    if ((view.kind === "week" && view.returnSlot !== undefined) || (view.kind === "progress" && view.returnSession !== undefined)) setView({ kind: view.kind });
  }, [screen, view]);

  const tabs = phase.kind === "week" && !signInShown;
  const next = tabs ? nextPreview(phase.history, session.plan, session.week, today()) : null;
  const { store } = base;
  const historyPending = auth.kind === "signed-in" && (status.kind === "idle" || status.kind === "loading");
  const sheetsPending = !spreadsheet.cached || (auth.kind === "signed-in" && navigator.onLine && ["idle", "loading"].includes(spreadsheet.state));
  const target = view.kind === "week" && view.target ? trainerTarget(feed.raw, view.target) : undefined;

  // Resolve the launch once. Sign-in stays in this document. A restored workout consumes the link.
  useLayoutEffect(() => {
    if (!link || phase.kind === "loading" || signInShown) return;
    const finish = (destination: View, clear = false) => {
      if (clear) replaceLink("");
      show(destination);
      resolve(null);
    };
    const home = () => finish({ kind: "week" }, true);
    if (phase.kind !== "week") return home();
    if (auth.kind === "checking") return;
    if (link.kind === "history") return finish({ kind: "progress" });
    if (link.kind === "week") return finish({ kind: "week" });
    if (link.kind === "session") {
      if (!store || historyPending || sheetsPending) return;
      let live = true;
      void store.loadSessionSeqs().then(
        (seqs) => {
          if (!live) return;
          const sheet = spreadsheet.sheets.find((s) => s.seq === link.seq);
          const key = sheet ? sheetKey(sheet) : phase.history.map(sessionKey).find((k) => seqs.get(k) === link.seq);
          if (key) finish({ kind: "session", key });
          else home();
        },
        () => live && home(),
      );
      return () => {
        live = false;
      };
    }
    if (!ready) return;
    if (link.kind === "next") {
      if (historyPending || sheetsPending || base.sheets !== spreadsheet.answer || active?.id !== (feed.activePlan === undefined ? latest : feed.activePlan)?.id) return;
      return next ? finish({ kind: "preview", ...next }) : home();
    }
    const item = trainerTarget(feed.raw, link);
    if (!item || !(item.target === "notes" || item.target === "message" || approvals.some((a) => a.approval.questionId === item.target))) return home();
    finish({ kind: "week", target: link });
  }, [
    link,
    phase,
    signInShown,
    auth,
    store,
    historyPending,
    sheetsPending,
    base.sheets,
    spreadsheet.answer,
    spreadsheet.sheets,
    ready,
    active,
    latest,
    feed,
    next,
    approvals,
  ]);

  const cardId = target?.target;
  useLayoutEffect(() => {
    if (!cardId || !tabs) return;
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-trainer]")).find((el) => el.dataset.trainer === cardId);
    if (card) {
      card.tabIndex = -1;
      card.focus();
      card.scrollIntoView({ block: "center" });
    }
  }, [cardId, tabs]);

  const setView = (destination: View) => {
    show(destination);
    const tab = tabOf(destination, next);
    replaceLink(tab === "today" || !tab ? "" : "tab=" + tab);
  };
  // Local-only sessions have no shareable seq yet. Leave History in the URL until the lookup succeeds.
  useEffect(() => {
    if (view.kind !== "session" || !store) return;
    let live = true;
    void store
      .loadSessionSeqs()
      .then((seqs) => {
        const seq = seqs.get(view.key) ?? spreadsheet.sheets.find((s) => sheetKey(s) === view.key)?.seq;
        if (seq && live) replaceLink("session=" + seq);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [view, store, spreadsheet.sheets, status]);
  useLayoutEffect(() => {
    if (phase.kind === "active") {
      window.scrollTo(0, 0);
      replaceLink("");
    }
  }, [phase.kind]);

  // Storage opens in milliseconds. Painting nothing until then keeps the first paint
  // the real layout, so nothing shifts when the workout arrives.
  if (phase.kind === "loading") return null;

  if (link && tabs) return <main role="status">Loading…</main>;
  const select = (tab: Tab) => {
    // A tab opens its screen at the top, where its heading takes focus.
    window.scrollTo(0, 0);
    if (tab === "today") setView({ kind: "week" });
    else if (tab === "history") setView({ kind: "progress" });
    else if (next) setView({ kind: "preview", ...next });
  };

  return (
    <div className="app" data-tabs={tabs ? "" : undefined}>
      {/* Sign-in takes over only the home screen, so a workout in progress always resumes straight to its set. */}
      {auth.kind === "signed-out" && signInShown ? (
        <SignIn registered={auth.registered} onAuth={setAuth} onContinue={defer} />
      ) : (
        <>
          {phase.kind === "week" && view.kind === "week" && (
            <Week
              message={target && "text" in target && target.text ? { title: target.title, text: target.text } : undefined}
              history={phase.history}
              session={session}
              notes={notes}
              approvals={approvals}
              onAnswer={answer}
              returnSlot={view.returnSlot}
              onPreview={(letter, slot) => setView({ kind: "preview", letter, slot })}
              onProgress={() => setView({ kind: "progress" })}
            />
          )}
          {phase.kind === "week" && view.kind === "preview" && (
            <Preview
              key={view.letter}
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
          {phase.kind === "week" && (view.kind === "progress" || view.kind === "session") && typeof screens === "string" && (
            <HistoryWait
              title={view.kind === "progress" ? "Progress" : "Session"}
              state={screens}
              session={session}
              onBack={() => setView(view.kind === "progress" ? { kind: "week" } : { kind: "progress", returnSession: view.key })}
            />
          )}
          {phase.kind === "week" && view.kind === "progress" && typeof screens === "object" && (
            <screens.Progress
              history={phase.history}
              sheets={spreadsheet.sheets}
              session={session}
              auth={auth}
              status={status}
              sheet={spreadsheet}
              onRetry={() => {
                sync();
                spreadsheet.retry();
              }}
              progress={progress}
              returnSession={view.returnSession}
              onBack={() => setView({ kind: "week" })}
              onSession={(key) => setView({ kind: "session", key })}
            />
          )}
          {phase.kind === "week" && view.kind === "session" && typeof screens === "object" && (
            <screens.SessionDetail
              history={phase.history}
              sheets={spreadsheet.sheets}
              session={session}
              sessionKey={view.key}
              onBack={() => setView({ kind: "progress", returnSession: view.key })}
            />
          )}
          {phase.kind === "active" && (
            <Active
              workout={phase.workout}
              history={phase.history}
              session={session}
              timers={timers}
              notes={notes}
              onLog={(set) => session.log(set) && timers.act("rest", start, { afterPaint: true })}
            />
          )}
          {session.saveError && (
            <p className="notice save-error" data-tone="error" role="alert" key={session.saveErrorKey}>
              {session.saveError}
            </p>
          )}
          {phase.kind === "finished" && (
            <Finished logged={phase.session} history={phase.history} synced={synced.has(sessionKey(phase.session))} session={session} timers={timers} />
          )}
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
      {tabs && <TabBar current={tabOf(view, next)} upNext={next !== null} onSelect={select} />}
    </div>
  );
};

type TimersApi = ReturnType<typeof useTimers>;

/** Superset number among the day's superset blocks, for "superset 2 of 5". */
const blockMeta = (workout: InProgress, slot: SetSlot | undefined): string => {
  const supersets = new Set(workout.order.filter((o) => isSuperset(workout, o.block)).map((o) => o.block));
  if (!slot) return "all sets logged";
  const blocks = [...new Set(workout.order.map((o) => o.block))];
  if (!supersets.has(slot.block)) return `straight sets · block ${blocks.indexOf(slot.block) + 1} of ${blocks.length}`;
  const n = [...supersets].sort((a, b) => a - b).indexOf(slot.block) + 1;
  return `superset ${n} of ${supersets.size}`;
};

/** The name the workout was prescribed with, so a plan that arrives during it renames nothing. */
const nameIn = (workout: InProgress, id: ExerciseId): string => workout.prescription.exercises.find((e) => e.exerciseId === id)?.name ?? id;

const isSuperset = (workout: InProgress, block: number) => new Set(workout.order.filter((o) => o.block === block).map((o) => o.exerciseId)).size > 1;

/** The workout's "more" sheet, a chunk of its own loaded on first open (from the service worker's cache when offline). */
const loadSheet = () => import("./WorkoutSheet.tsx");
type Sheet = Awaited<ReturnType<typeof loadSheet>>["WorkoutSheet"];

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
  const pairTitle = blockIds.map((id) => cueFor(id, nameIn(workout, id)).label).join(" + ");
  const resting = timers.views.rest.kind === "running" && !timers.views.rest.done;
  const current = next ? cueFor(next.exercise.exerciseId, next.exercise.name) : null;
  // The "more" sheet open on a move, once its chunk has loaded.
  const [sheet, setSheet] = useState<{ readonly Sheet: Sheet; readonly move: ExerciseId } | null>(null);
  // What the last change from the sheet did, for a screen reader: the sheet is gone once it says it. Cleared on each open, so
  // the same change made twice is said twice.
  const [said, setSaid] = useState("");
  // A change refused for another tab's workout, or one not saved, is no longer what the status line says.
  const { saveError, saveErrorKey } = session;
  useEffect(() => {
    if (saveError) setSaid("");
  }, [saveError, saveErrorKey]);
  // Whether the sheet's code last failed to load, as on a first visit offline before the service worker has cached it.
  const [unloaded, setUnloaded] = useState(false);
  const openSheet = (move: ExerciseId) => {
    setSaid("");
    setUnloaded(false);
    loadSheet().then(
      (m) => setSheet({ Sheet: m.WorkoutSheet, move }),
      () => setUnloaded(true),
    );
  };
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
            <div className="title">
              <h1>{pairTitle}</h1>
              <div className="sub">{sub}</div>
            </div>
            <LoopAndCue exercise={next.exercise} cue={current} />
            {/* A set added or taken back changes only the count in the title: the values typed stay. */}
            <SetStage
              key={`${workout.logged.length}:${JSON.stringify([next.slot, next.weight, next.reps, next.last])}`}
              next={next}
              plan={session.plan}
              label={current.label}
              mode={mode}
              onLog={onLog}
            />
          </>
        ) : (
          <section className="card" aria-labelledby="all-logged">
            <span className="card-head">Session {letter}</span>
            <h1 className="today-title" id="all-logged">
              All sets logged
            </h1>
            <p className="card-empty">Save the session, then cool down.</p>
            <button className="btn btn-primary" type="button" onClick={() => void session.finish()}>
              Finish session
            </button>
          </section>
        )}
        <DayList workout={workout} onMore={openSheet} />
        {sheet && (
          <sheet.Sheet
            workout={workout}
            history={history}
            plan={session.plan}
            move={sheet.move}
            onChange={session.edit}
            problem={saveError ? { text: saveError, key: saveErrorKey } : null}
            onClose={(done) => {
              setSheet(null);
              setSaid(done);
            }}
          />
        )}
        <p className="sr" role="status">
          {said}
        </p>
        {unloaded && (
          <p className="notice" data-tone="error" role="alert">
            This move’s options could not load. Check the connection, then tap its “more” button again.
          </p>
        )}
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
        <span className="card-head">Cue · {cue.label.toLowerCase()}</span>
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

/** Every move of the day with its target, its sets logged so far as hit or miss, and the set up next. Each has a "more" button. */
const DayList = ({ workout, onMore }: { workout: InProgress; onMore: (id: ExerciseId) => void }) => {
  const here = workout.order[workout.logged.length];
  return (
    <section className="card" aria-labelledby="day-list">
      <h2 className="card-head" id="day-list">
        This session
      </h2>
      <ol className="day">
        {dayMoves(workout).map(({ exercise, sets, planned, replaces }) => {
          const current = here?.exerciseId === exercise.exerciseId;
          const skipped = planned === 0;
          return (
            <li key={exercise.exerciseId} data-state={current ? "current" : skipped ? "skipped" : sets.length === planned ? "done" : undefined}>
              <span className="day-name">
                <span>{exercise.name}</span>
                {replaces && <span className="day-for"> in place of {replaces.name}</span>}
              </span>
              {skipped ? <span className="last">skipped</span> : <Target dose={exercise} />}
              {/* Below the name and target, so the header keeps its width whatever font has loaded. */}
              <div className="day-row">
                {!skipped && (
                  <ol className="day-sets" aria-label={`${exercise.name} sets`}>
                    {Array.from({ length: planned }, (_, i) => {
                      const done = sets[i];
                      const now = current && here.setIndex === i;
                      return (
                        <li className="pill" key={i} data-state={done ? "done" : now ? "here" : "upcoming"} aria-current={now ? "step" : undefined}>
                          {done || now ? <span className="sr">Set {i + 1}, </span> : null}
                          {done ? (
                            <>
                              <span aria-hidden="true">
                                {kg(done.set.weight)}×{done.set.reps}
                              </span>
                              <span className="sr">
                                {kg(done.set.weight)} kg, {done.set.reps} reps,{" "}
                              </span>
                              <span className="hit" data-hit={done.hit ? "" : undefined}>
                                {done.hit ? "hit" : "miss"}
                              </span>
                            </>
                          ) : now ? (
                            "now"
                          ) : (
                            `set ${i + 1}`
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
                <button
                  className="icon-btn more-btn"
                  type="button"
                  data-more={exercise.exerciseId}
                  aria-label={`More for ${exercise.name}`}
                  aria-haspopup="dialog"
                  onClick={(e) => {
                    // Safari leaves a tapped button unfocused. Focused first, it is where the sheet gives focus back.
                    e.currentTarget.focus();
                    onMore(exercise.exerciseId);
                  }}
                >
                  <Dots />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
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
      <button
        type="button"
        role="switch"
        id={id}
        className="switch"
        aria-checked={checked}
        data-checked={checked ? "" : undefined}
        onClick={() => onChange(!checked)}
        aria-describedby={`${id}-hint`}
      >
        <span className="switch-thumb" data-checked={checked ? "" : undefined} />
      </button>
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
    <section className="card timer" data-state={state} aria-labelledby={id} data-timer={name.toLowerCase()}>
      <div className="timer-head">
        <h2 className="card-head" id={id}>
          {state === "run" && <span className="dot" aria-hidden="true" />}
          {name}
        </h2>
        <span className="last">{status}</span>
      </div>
      <div className="time">{clock(view.remainingMs)}</div>
      <div className="sr" role="status">
        {view.done ? `${name} done` : ""}
      </div>
      <div className="timer-actions">
        {view.kind === "running" && !view.done && (
          <>
            <button className="timer-btn" type="button" onClick={() => act(pause)}>
              Pause
            </button>
            <button className="timer-btn" type="button" onClick={() => act(skip)}>
              Skip
            </button>
          </>
        )}
        {view.kind === "paused" && (
          <>
            <button className="timer-btn" type="button" onClick={() => act(resume)}>
              Resume
            </button>
            <button className="timer-btn" type="button" onClick={() => act(skip)}>
              Skip
            </button>
          </>
        )}
        {view.kind === "idle" && (
          <button className="timer-btn" type="button" onClick={() => act(start)}>
            Start
          </button>
        )}
        {view.done && (
          <>
            <button className="timer-btn" type="button" onClick={() => act(start)}>
              Again
            </button>
            <button className="timer-btn" type="button" onClick={() => act(skip)}>
              Clear
            </button>
          </>
        )}
      </div>
    </section>
  );
};

const Finished = ({
  logged,
  history,
  synced,
  session,
  timers,
}: {
  logged: LoggedSession;
  history: readonly LoggedSession[];
  synced: boolean;
  session: SessionApi;
  timers: TimersApi;
}) => {
  const sets = logged.exercises.reduce((n, e) => n + e.sets.length, 0);
  const next = nextTargets(history, session.nextPlan, logged, today());
  return (
    <>
      <AppBar meta={`session ${logged.letter} · finished`} session={session} back={session.home} />
      <main className="main">
        <div className="title">
          <h1>Session {logged.letter} saved</h1>
          <div className="sub">
            {sets} set{sets === 1 ? "" : "s"} · {logged.exercises.length} move{logged.exercises.length === 1 ? "" : "s"}
            {logged.tags.includes("rough-night") ? " · rough night" : ""}
          </div>
          <p className="sub" role="status">
            {synced ? "Synced" : "Saved on this device"}
          </p>
        </div>
        <section className="card" aria-labelledby="saved-list">
          <h2 className="card-head" id="saved-list">
            Logged
          </h2>
          <ul className="saved">
            {logged.exercises.map((e) => (
              <li key={e.exerciseId}>
                <span>{session.nameOf(e.exerciseId)}</span>
                <span className="last">{e.sets.map((s) => `${kg(s.weight)}×${s.reps}`).join(" · ")}</span>
                {next
                  .filter((n) => n.exerciseId === e.exerciseId)
                  .map((n) => (
                    <span className="next" key={n.exerciseId}>
                      Next time <Target dose={n} />
                    </span>
                  ))}
              </li>
            ))}
          </ul>
          <button className="btn btn-primary" type="button" onClick={session.startNext}>
            Start next session
          </button>
          <button className="btn btn-secondary" type="button" onClick={session.home}>
            Back to this week
          </button>
        </section>
        <TimerCards timers={timers} />
      </main>
    </>
  );
};

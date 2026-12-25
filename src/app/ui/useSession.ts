import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nextSession } from "../../engine/prescribe.ts";
import type { ExerciseId, LoggedSession, LoggedSet, Plan } from "../../engine/types.ts";
import { mergeHistory, parseBackup, sessionKey, toBackup } from "../backup.ts";
import { devFixturePlan } from "../dev-fixture.ts";
import { plan as realPlan } from "../../plan/plan.ts";
import { sheetSeed, type Spreadsheet } from "../spreadsheet.ts";
import { openStore, StaleWorkout, type Store } from "../storage.ts";
import { today } from "../today.ts";
import { weekOf, type ActivePlan } from "../trainer-plan.ts";
import { logSet, setRoughNight, startWorkout, toLoggedSession, type InProgress } from "../workout.ts";

/** The built-in split is empty, so until the trainer's plan arrives the dev fixture runs in development. */
const realSplitMissing = Object.values(realPlan.days).every((d) => d.blocks.length === 0);
export const usingFixture = import.meta.env.DEV && realSplitMissing;
/** What the app runs on with no trainer plan on the device. */
const fallbackPlan: Plan = usingFixture ? devFixturePlan : realPlan;

/**
 * The name in the plan's catalog, then in an earlier trainer plan's, then in the built-in one, so a move logged under an
 * older plan keeps its name. Else the id.
 */
const nameIn = (plan: Plan, earlier: ReadonlyMap<string, string>, id: ExerciseId): string =>
  plan.catalog.find((e) => e.id === id)?.name ?? earlier.get(id) ?? fallbackPlan.catalog.find((e) => e.id === id)?.name ?? id;

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NO_SHEETS: Spreadsheet = { sessions: [], truncated: false };

const STALE = "bend-stale-workout";

/**
 * Another tab changed the stored workout since this tab last read or wrote it, so this tab's change
 * was not made. The tab loads again from storage, as on opening, and says why once it has.
 */
const reloadStale = () => {
  try {
    sessionStorage.setItem(STALE, "1");
  } catch {}
  location.reload();
};

/** Whether this load follows reloadStale, which it then forgets. */
const reloadedStale = (): boolean => {
  try {
    const was = sessionStorage.getItem(STALE) !== null;
    sessionStorage.removeItem(STALE);
    return was;
  } catch {
    return false;
  }
};

/** A workout saved before workouts kept their plan ran on the built-in one, and keeps running on it. */
const withPlan = (w: InProgress | null): InProgress | null => (w && !w.plan ? { ...w, plan: fallbackPlan } : w);

/** History for the finished screen: current sessions, plus this one if it is not already there. */
export const historyWithSession = (history: readonly LoggedSession[], session: LoggedSession): readonly LoggedSession[] =>
  history.some((s) => sessionKey(s) === sessionKey(session)) ? history : [...history, session];

/**
 * The history a server read left stored, in its order, then any session `shown` holds that it lacks, such as one saved while
 * a history read failed. `shown` itself when that is the same sessions in the same order.
 */
export const mergePulled = (shown: readonly LoggedSession[], pulled: readonly LoggedSession[]): readonly LoggedSession[] => {
  const keys = new Set(pulled.map(sessionKey));
  const merged = [...pulled, ...shown.filter((s) => !keys.has(sessionKey(s)))];
  const same =
    merged.length === shown.length &&
    merged.every((s, i) => {
      const before = shown[i];
      return before !== undefined && sessionKey(s) === sessionKey(before);
    });
  return same ? shown : merged;
};

export type Phase =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "week"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "active"; readonly history: readonly LoggedSession[]; readonly workout: InProgress }
  | {
      readonly kind: "finished";
      readonly history: readonly LoggedSession[];
      readonly session: LoggedSession;
      readonly plan?: Plan | undefined;
      readonly startedAt?: number | undefined;
      readonly finishedAt: number;
    };

/**
 * Stores the session, only while storage still holds `expected` when given (StaleWorkout otherwise), then reloads history.
 * `guard` is set for the whole call.
 * It is cleared only when finishSession itself fails, so a later update cannot
 * write the workout back after the session is already stored. A history read that
 * succeeds also becomes `pulled`, the history a server read last left.
 */
export const finishLoggedSession = async (
  store: Pick<Store, "finishSession" | "loadHistory">,
  session: LoggedSession,
  guard: { current: boolean },
  pulled: { current: readonly LoggedSession[] },
  expected?: InProgress | null,
): Promise<{ ok: true; history: readonly LoggedSession[] } | { ok: false; committed: boolean; error: unknown }> => {
  guard.current = true;
  let committed = false;
  try {
    await store.finishSession(session, expected);
    committed = true;
    const history = await store.loadHistory();
    pulled.current = history;
    return { ok: true, history };
  } catch (error) {
    if (!committed) guard.current = false;
    return { ok: false, committed, error };
  }
};

/**
 * The phase with `change` made to its workout. The workout's write starts with `save` and nothing waits on it, so the screen
 * shows the change at once. IndexedDB commits writes in the order they start, so the stored workout ends on the last change
 * and a finish started later lands after it.
 */
export const changeWorkout = (now: Phase, change: (w: InProgress) => InProgress, save: (w: InProgress) => unknown): Phase => {
  if (now.kind !== "active") return now;
  const workout = change(now.workout);
  save(workout);
  return { ...now, workout };
};

/** `sheets`: the spreadsheet history, whose last weight for a move is the start weight of a move the app never logged. */
const fresh = (history: readonly LoggedSession[], plan: Plan, sheets: Spreadsheet): InProgress =>
  startWorkout(nextSession(history, plan, today(), sheetSeed(sheets, plan)), plan);

/**
 * Whether the workout is still as it started: nothing logged, tagged or changed. A set logged and taken back leaves it
 * untouched again. Such a workout is not resumed on load, and an import prescribes it again.
 */
const untouched = (w: InProgress): boolean => {
  try {
    return (
      w.logged.length + w.tags.length + w.dropped.length === 0 && JSON.stringify(startWorkout(w.prescription, w.plan ?? fallbackPlan).order) === JSON.stringify(w.order)
    );
  } catch {
    return false;
  }
};

/**
 * The phase with the history a server read left stored (mergePulled). This Week and the finished screen show it and
 * prescribe from it. A workout the lifter has not changed yet is prescribed again from it whenever that prescribes it
 * differently (another session, or other weights), so one started before the read landed becomes the right session. A
 * workout they changed keeps the history it started with and every change, so new history only changes the next
 * prescription.
 */
export const withPulledHistory = (now: Phase, history: readonly LoggedSession[], sheets: Spreadsheet = NO_SHEETS): Phase => {
  if (now.kind === "loading" || now.kind === "failed" || (now.kind === "active" && !untouched(now.workout))) return now;
  const merged = mergePulled(now.history, history);
  if (merged === now.history) return now;
  return now.kind === "active" ? prescribeAgain(now, merged, sheets) : { ...now, history: merged };
};

/**
 * A workout the lifter has not changed, prescribed again from `history`: the same workout with `history` when that gives
 * the same prescription, or This Week when the engine refuses the history (the clock moved back past a session).
 */
const prescribeAgain = (now: Phase & { kind: "active" }, history: readonly LoggedSession[], sheets: Spreadsheet): Phase => {
  try {
    const { prescription, order } = fresh(history, now.workout.plan ?? fallbackPlan, sheets);
    // The same prescription keeps the workout on screen, with the newest history for what comes after it.
    if (JSON.stringify(prescription) !== JSON.stringify(now.workout.prescription)) return { ...now, history, workout: { ...now.workout, prescription, order } };
    return history === now.history ? now : { ...now, history };
  } catch {
    return { kind: "week", history };
  }
};

/**
 * The phase with start weights from `sheets`: a workout the lifter has not changed yet is prescribed again with them, so
 * spreadsheet history that arrives after Start still reaches it. Any other phase is left as it is.
 */
export const withSheets = (now: Phase, sheets: Spreadsheet): Phase => (now.kind === "active" && untouched(now.workout) ? prescribeAgain(now, now.history, sheets) : now);

/**
 * The phase a new workout starts in, on `held`, the last trainer plan this tab read: a new workout is between workouts, so
 * a plan a finished workout held back applies to it. When the engine refuses the history, This Week stays and shows why.
 */
export const startPhase = (now: Phase, held: ActivePlan | null, sheets: Spreadsheet = NO_SHEETS): Phase => {
  if (now.kind !== "week" && now.kind !== "finished") return now;
  try {
    return { kind: "active", history: now.history, workout: fresh(now.history, held?.plan ?? fallbackPlan, sheets) };
  } catch {
    return { kind: "week", history: now.history };
  }
};

/**
 * Where the app is on load: a workout begun today resumes, so a reload mid-set lands on the set; otherwise this week. A
 * workout has begun once a set, a skip, a swap, a reorder, an added set or a tag changed it from how it started.
 * The engine checks the history first, so one it rejects shows the failed screen, not a blank page.
 */
const settle = (history: readonly LoggedSession[], saved: InProgress | null, plan: Plan): Phase => {
  if (saved && saved.prescription.date === today() && !untouched(saved)) return { kind: "active", history, workout: saved };
  nextSession(history, plan, today());
  return { kind: "week", history };
};

export const useSession = () => {
  const [store, setStore] = useState<Store | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  /** The workout this tab last read from storage or wrote to it, or null for none: every write saves only over it. */
  const seen = useRef<InProgress | null>(null);
  // The tab's workout writes, one after another: each starts once the one before has settled, over what storage then holds
  // as far as this tab knows. Nothing on screen waits for them.
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const queue = useCallback(<T>(write: (expected: InProgress | null) => Promise<T>): Promise<T> => {
    const run = writes.current.then(() => write(seen.current));
    writes.current = run.catch(() => undefined);
    return run;
  }, []);
  /** The trainer's plan the app runs on, kept on the device. Null runs the built-in plan. */
  const [active, setActive] = useState<ActivePlan | null>(null);
  /** The last trainer plan the device knows: stored, then each feed read's answer. Shown between workouts. */
  const [latest, setLatest] = useState<ActivePlan | null>(null);
  const applied = active?.plan ?? fallbackPlan;
  // A workout, and the finished screen after it, run on the plan the workout started from.
  const plan = (phase.kind === "active" ? phase.workout.plan : phase.kind === "finished" ? phase.plan : undefined) ?? applied;
  const week = useMemo(() => weekOf(active), [active]);
  const [earlier, setEarlier] = useState(NO_NAMES);
  const [sheets, setSheets] = useState(NO_SHEETS);
  // The same sheets, for callbacks that outlive the render they came from.
  const sheetsNow = useRef(NO_SHEETS);
  /** Takes the spreadsheet history on the device as start weights for moves the app never logged. */
  const adoptSheets = useCallback((next: Spreadsheet) => {
    sheetsNow.current = next;
    setSheets(next);
    setPhase((now) => withSheets(now, next));
  }, []);
  const nameOf = useCallback((id: ExerciseId) => nameIn(plan, earlier, id), [plan, earlier]);
  // Each notice counts, so the same words shown again are announced again.
  // The count never goes back, through clears too, so a later notice is always a new one to a reader of the key.
  const [notice, setNotice] = useState<{ readonly text: string; readonly n: number } | null>(null);
  const notices = useRef(0);
  const setSaveError = useCallback((text: string | null) => setNotice(text === null ? null : { text, n: ++notices.current }), []);
  const failed = (what: string, recovery: string) => (e: unknown) => setSaveError(`${what} was not saved: ${e instanceof Error ? e.message : String(e)}. ${recovery}`);

  useEffect(() => {
    let live = true;
    // Read once, at the start: a load that fails forgets it too, so it never shows on a later load out of context.
    const wasStale = reloadedStale();
    (async () => {
      const s = await openStore();
      // A plan that cannot be read is no reason to keep the workout from opening: the built-in plan runs instead.
      const [stored, found, cached, names] = await Promise.all([
        s.loadHistory(),
        s.loadInProgress(),
        // Unreadable, the built-in plan runs until a feed read stores the trainer's answer over it.
        s.loadPlan().catch(() => null),
        s.loadPlanNames().catch(() => NO_NAMES),
      ]);
      // A workout saved before workouts kept their plan ran on the built-in one, and keeps running on it.
      const saved = withPlan(found);
      // A workout left unfinished on an earlier day is that day's session: save it, then start today fresh.
      const leftover = saved && saved.prescription.date !== today() ? toLoggedSession(saved) : null;
      // Only over the workout read above: a tab left open overnight may have logged a set since, and then this load runs again.
      if (leftover) await s.finishSession(leftover, found);
      const history = leftover ? await s.loadHistory() : stored;
      seen.current = leftover ? null : found;
      if (!live) return;
      setStore(s);
      setActive(cached);
      setLatest(cached);
      setEarlier(names);
      setPhase(settle(history, saved, cached?.plan ?? fallbackPlan));
      if (wasStale) setSaveError("Your last change was not made: the workout was changed in another tab. The app reloaded what is saved.");
    })().catch((e: unknown) => {
      if (e instanceof StaleWorkout) return location.reload();
      if (live) setPhase({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      live = false;
    };
  }, []);

  /** True while a finish stores the session. */
  const [saving, setSaving] = useState(false);
  // The same fact as `saving`, readable synchronously from callbacks that outlive the render they came from.
  const savingNow = useRef(false);
  const importing = useRef(false);

  /**
   * Shows the changed workout at once and saves it in the background. Returns false when there is no workout to change. The
   * save goes through only while storage still holds the workout this tab last read or wrote; otherwise the tab reloads.
   */
  const update = useCallback(
    (change: (w: InProgress) => InProgress): boolean => {
      if (!store || savingNow.current) return false;
      const next = changeWorkout(phase, change, (w) =>
        queue(async (expected) => {
          await store.saveInProgress(w, expected);
          seen.current = w;
        }).then(
          () => setSaveError(null),
          (e: unknown) => (e instanceof StaleWorkout ? reloadStale() : failed("Your last change", "Your next change or Finish saves it again.")(e)),
        ),
      );
      if (next.kind !== "active") return false;
      // Onto the phase as it is now: an import may have brought in history since the last render.
      setPhase((now) => (now.kind === "active" ? { ...now, workout: next.workout } : now));
      return true;
    },
    [store, phase, queue],
  );

  const log = useCallback((set: LoggedSet) => update((w) => logSet(w, set)), [update]);
  const roughNight = useCallback((on: boolean) => update((w) => setRoughNight(w, on)), [update]);
  // The newest full read of stored history (a pull, a finish or an import), for the way back from a workout or the finished
  // screen: it holds anything a pull stored while a workout kept its own history.
  const pulled = useRef<readonly LoggedSession[]>([]);
  const adoptHistory = useCallback((history: readonly LoggedSession[]) => {
    pulled.current = history;
    setPhase((now) => withPulledHistory(now, history, sheetsNow.current));
  }, []);

  /** Saves the session. Returns false when nothing was logged, so there is nothing to save. */
  const finish = useCallback(async (): Promise<boolean> => {
    if (!store || phase.kind !== "active" || saving || savingNow.current) return false;
    const session = toLoggedSession(phase.workout);
    if (!session) return false;
    const finished = { kind: "finished", session, plan: phase.workout.plan, startedAt: phase.workout.startedAt, finishedAt: Date.now() } as const;
    // Mark this finish pending before the first await, so a Rough-night toggle (or any
    // other update) cannot write the workout back after finishSession has deleted it.
    setSaving(true);
    savingNow.current = true;
    const result = await queue((expected) => finishLoggedSession(store, session, savingNow, pulled, expected));
    setSaving(false);
    // A stored session took the workout out of storage with it.
    if (result.ok || result.committed) seen.current = null;
    if (result.ok) {
      setSaveError(null);
      setPhase({ ...finished, history: result.history });
      return true;
    }
    if (result.committed) {
      // The session is stored; the history read failed. Stay on the finished
      // screen with the session we just saved, and keep updates blocked.
      setSaveError(null);
      setPhase((now) => {
        // A read that landed during the workout is in `pulled`, so the next session and an export still see it.
        const history = mergePulled(now.kind === "loading" || now.kind === "failed" ? [] : now.history, pulled.current);
        return { ...finished, history: historyWithSession(history, session) };
      });
      return true;
    }
    if (result.error instanceof StaleWorkout) reloadStale();
    else failed("The session", "Try again before closing the app.")(result.error);
    return false;
  }, [store, phase, saving, queue]);

  const learn = useCallback((plan: ActivePlan | null) => {
    setLatest((now) => (now?.id === plan?.id ? now : plan));
    if (plan) setEarlier((now) => new Map([...now, ...plan.plan.catalog.map((e): [string, string] => [e.id, e.name])]));
  }, []);

  /** Stores a successful feed read's answer, which shows between workouts. A failed write still uses it, and the next read writes again. */
  const recordPlan = useCallback(
    (answer: ActivePlan | null) => {
      if (!store) return;
      store.recordPlan(answer).catch((e: unknown) => console.warn("bend: the trainer's plan was not stored on this device.", e));
      learn(answer);
    },
    [store, learn],
  );

  /** Shows the last answer. App calls it between workouts only. */
  const showLatest = useCallback(() => setActive(latest), [latest]);

  /** Starts the next session on the last answer, shown at the same time if a workout held it back. */
  const startNext = useCallback(() => {
    if (phase.kind !== "week" && phase.kind !== "finished") return;
    savingNow.current = false;
    setSaveError(null);
    setActive(latest);
    setPhase((now) => startPhase(now, latest, sheetsNow.current));
  }, [phase.kind, latest]);

  /** Back to this week. With sets logged, the way out is Finish early. A workout left with nothing logged is dropped. */
  const home = useCallback(() => {
    if (phase.kind === "finished" || (phase.kind === "active" && phase.workout.logged.length === 0)) {
      // What storage holds as far as this tab knows goes, unless another tab has changed it since.
      if (phase.kind === "active" && store) {
        queue(async (left) => {
          // A set taken back on screen whose save failed is still stored. It is not this tab's to drop: loading again
          // shows the workout with it.
          if (left && left.logged.length > 0) return location.reload();
          // Also with none stored as far as this tab knows: a workout another tab saved since loads now, before this tab
          // starts one of its own over it.
          await store.discardIfStill(left);
          seen.current = null;
        }).catch((e: unknown) => (e instanceof StaleWorkout ? reloadStale() : failed("Leaving the workout", "It may open again on the next load.")(e)));
      }
      setPhase(withPulledHistory({ kind: "week", history: phase.history }, pulled.current));
    }
  }, [phase, store, queue]);

  const exportFile = useCallback((): string | null => {
    if (phase.kind === "loading" || phase.kind === "failed") return null;
    return JSON.stringify(toBackup(phase.history, new Date().toISOString()), null, 2);
  }, [phase]);

  /** Merges a backup file into the stored history and stays on the same screen. Returns a message for the user. */
  const importFile = useCallback(
    async (file: Blob): Promise<{ ok: boolean; message: string }> => {
      if (!store || phase.kind === "loading" || phase.kind === "failed") return { ok: false, message: "Still loading." };
      // One at a time, held from before the file is read until its sessions are stored.
      if (importing.current) return { ok: false, message: "An import is already running." };
      importing.current = true;
      try {
        const parsed = parseBackup(await file.text(), today());
        if (!parsed.ok) return { ok: false, message: parsed.error };
        // Against what is stored now, not the history on screen, which may be older.
        const { added, duplicates } = mergeHistory(await store.loadHistory(), parsed.backup.sessions);
        await store.addSessions(added);
        const history = await store.loadHistory();
        pulled.current = history;
        // Applied to the phase as it is now, since the screen may have moved on while the import ran. A workout the lifter
        // has not changed yet is prescribed again; one they skipped, swapped, reordered or logged in keeps their changes.
        setPhase((now) => {
          if (now.kind === "loading" || now.kind === "failed") return now;
          return now.kind === "active" && untouched(now.workout) ? prescribeAgain(now, history, sheetsNow.current) : { ...now, history };
        });
        const skipped = duplicates > 0 ? `, ${duplicates} already here` : "";
        return { ok: true, message: `Imported ${added.length} session${added.length === 1 ? "" : "s"}${skipped}.` };
      } finally {
        importing.current = false;
      }
    },
    [store, phase],
  );

  return {
    store,
    phase,
    saving,
    saveError: notice?.text ?? null,
    saveErrorKey: notice?.n ?? 0,
    log,
    /** Makes a change to the workout in progress, shown at once and saved like a logged set. */
    edit: update,
    roughNight,
    finish,
    startNext,
    home,
    exportFile,
    importFile,
    adoptHistory,
    adoptSheets,
    /** The spreadsheet history: Start and the previews take a move's start weight from it when the app never logged it. */
    sheets,
    active,
    latest,
    plan,
    /** The plan Start next session runs on: the last answer, which a finished workout no longer holds back. */
    nextPlan: latest?.plan ?? fallbackPlan,
    week,
    nameOf,
    recordPlan,
    showLatest,
  };
};

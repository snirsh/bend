import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { nextSession } from "../../engine/prescribe.ts";
import type { ExerciseId, LoggedSession, LoggedSet, Plan } from "../../engine/types.ts";
import { mergeHistory, parseBackup, sessionKey, toBackup } from "../backup.ts";
import { devFixturePlan } from "../dev-fixture.ts";
import { plan as realPlan } from "../../plan/plan.ts";
import { openStore, type Store } from "../storage.ts";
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

/**
 * The id of a trainer plan the feed withdrew, kept outside IndexedDB, so a stored copy whose removal failed is not
 * brought back on the next start. Cleared once a plan write commits, when the stored plan is the truth again.
 */
const WITHDRAWN = "bend-withdrawn-plan";
const withdrawn = {
  get: (): string | null => {
    try {
      return localStorage.getItem(WITHDRAWN);
    } catch {
      return null;
    }
  },
  set: (id: string | null) => {
    try {
      if (id === null) localStorage.removeItem(WITHDRAWN);
      else localStorage.setItem(WITHDRAWN, id);
    } catch {}
  },
};

/** History for the finished screen: current sessions, plus this one if it is not already there. */
export const historyWithSession = (history: readonly LoggedSession[], session: LoggedSession): readonly LoggedSession[] =>
  history.some((s) => sessionKey(s) === sessionKey(session)) ? history : [...history, session];

export type Phase =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "week"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "active"; readonly history: readonly LoggedSession[]; readonly workout: InProgress }
  | { readonly kind: "finished"; readonly history: readonly LoggedSession[]; readonly session: LoggedSession; readonly plan?: Plan | undefined };

/**
 * Stores the session, then reloads history. `guard` is set for the whole call.
 * It is cleared only when finishSession itself fails, so a later update cannot
 * write the workout back after the session is already stored.
 */
export const finishLoggedSession = async (
  store: Pick<Store, "finishSession" | "loadHistory">,
  session: LoggedSession,
  guard: { current: boolean },
): Promise<{ ok: true; history: readonly LoggedSession[] } | { ok: false; committed: boolean; error: unknown }> => {
  guard.current = true;
  let committed = false;
  try {
    await store.finishSession(session);
    committed = true;
    return { ok: true, history: await store.loadHistory() };
  } catch (error) {
    if (!committed) guard.current = false;
    return { ok: false, committed, error };
  }
};

const fresh = (history: readonly LoggedSession[], plan: Plan): InProgress => startWorkout(nextSession(history, plan, today()), plan);

/**
 * Where the app is on load: a workout with sets logged today resumes, so a reload mid-set lands on the set; otherwise
 * this week. The engine checks the history first, so one it rejects shows the failed screen, not a blank page.
 */
const settle = (history: readonly LoggedSession[], saved: InProgress | null, plan: Plan): Phase => {
  if (saved && saved.logged.length > 0 && saved.prescription.date === today()) return { kind: "active", history, workout: saved };
  nextSession(history, plan, today());
  return { kind: "week", history };
};

export const useSession = () => {
  const [store, setStore] = useState<Store | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  /** The trainer's plan the app runs on, kept on the device. Null runs the built-in plan. */
  const [active, setActive] = useState<ActivePlan | null>(null);
  /** The id of the trainer plan IndexedDB holds, set only once a write commits, so a failed one is tried again. */
  const [storedId, setStoredId] = useState<string | null>(null);
  const writing = useRef<{ readonly id: string | null } | null>(null);
  const applied = active?.plan ?? fallbackPlan;
  // A workout, and the finished screen after it, run on the plan the workout started from.
  const plan = (phase.kind === "active" ? phase.workout.plan : phase.kind === "finished" ? phase.plan : undefined) ?? applied;
  const week = useMemo(() => weekOf(active), [active]);
  const [earlier, setEarlier] = useState(NO_NAMES);
  const nameOf = useCallback((id: ExerciseId) => nameIn(plan, earlier, id), [plan, earlier]);
  // The plan a new workout starts on, for updates that land after the render they came from, such as an import's.
  const planNow = useRef(applied);
  useLayoutEffect(() => {
    planNow.current = applied;
  }, [applied]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const failed = (what: string) => (e: unknown) =>
    setSaveError(`${what} was not saved: ${e instanceof Error ? e.message : String(e)}. Try again before closing the app.`);

  useEffect(() => {
    let live = true;
    (async () => {
      const s = await openStore();
      // A plan that cannot be read is no reason to keep the workout from opening: the built-in plan runs instead.
      const [stored, saved, cached, names] = await Promise.all([
        s.loadHistory(),
        s.loadInProgress(),
        s.loadPlan().catch(() => null),
        s.loadPlanNames().catch(() => NO_NAMES),
      ]);
      // A workout left unfinished on an earlier day is that day's session: save it, then start today fresh.
      const leftover = saved && saved.prescription.date !== today() ? toLoggedSession(saved) : null;
      if (leftover) await s.finishSession(leftover);
      const history = leftover ? await s.loadHistory() : stored;
      if (!live) return;
      setStore(s);
      const kept = cached && cached.id === withdrawn.get() ? null : cached;
      setActive(kept);
      setStoredId(cached?.id ?? null);
      setEarlier(names);
      setPhase(settle(history, saved, kept?.plan ?? fallbackPlan));
    })().catch((e: unknown) => {
      if (live) setPhase({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      live = false;
    };
  }, []);

  const [saving, setSaving] = useState(false);
  // The same fact as `saving`, readable synchronously from callbacks that outlive the render they came from.
  const savingNow = useRef(false);
  const importing = useRef(false);

  /**
   * Saves the changed workout and shows it only once the IndexedDB transaction has committed.
   * Until then the screen keeps the last saved state, so a reload or a killed app never loses
   * something the screen already showed as done. Resolves true when saved.
   */
  const update = useCallback(
    async (change: (w: InProgress) => InProgress): Promise<boolean> => {
      if (!store || phase.kind !== "active" || saving || savingNow.current) return false;
      const workout = change(phase.workout);
      savingNow.current = true;
      setSaving(true);
      try {
        await store.saveInProgress(workout);
        setSaveError(null);
        // Onto the phase as it is now: an import may have brought in history while the write ran.
        setPhase((now) => (now.kind === "active" ? { ...now, workout } : now));
        return true;
      } catch (e) {
        failed("Your last change")(e);
        return false;
      } finally {
        savingNow.current = false;
        setSaving(false);
      }
    },
    [store, phase, saving],
  );

  const log = useCallback((set: LoggedSet) => update((w) => logSet(w, set)), [update]);
  const roughNight = useCallback((on: boolean) => update((w) => setRoughNight(w, on)), [update]);

  /** Saves the session. Returns false when nothing was logged, so there is nothing to save. */
  const finish = useCallback(async (): Promise<boolean> => {
    // A set still saving is not in `phase` yet; finishing now would save the session without it.
    if (!store || phase.kind !== "active" || saving || savingNow.current) return false;
    const session = toLoggedSession(phase.workout);
    if (!session) return false;
    // Mark this finish pending before the first await, so a Rough-night toggle (or any
    // other update) cannot write the workout back after finishSession has deleted it.
    setSaving(true);
    const result = await finishLoggedSession(store, session, savingNow);
    setSaving(false);
    if (result.ok) {
      setSaveError(null);
      setPhase({ kind: "finished", history: result.history, session, plan: phase.workout.plan });
      return true;
    }
    if (result.committed) {
      // The session is stored; the history read failed. Stay on the finished
      // screen with the session we just saved, and keep updates blocked.
      setSaveError(null);
      setPhase((now) => {
        const history = now.kind === "loading" || now.kind === "failed" ? [] : now.history;
        return { kind: "finished", history: historyWithSession(history, session), session, plan: phase.workout.plan };
      });
      return true;
    }
    failed("The session")(result.error);
    return false;
  }, [store, phase, saving]);

  /**
   * Runs on `next` from now on and stores it for the next start. A failed write leaves `storedId` as it was, so the next
   * feed answer writes again. A withdrawn plan is marked first, so a copy that fails to go is not used offline.
   */
  const applyPlan = useCallback(
    (next: ActivePlan | null) => {
      setActive(next);
      if (next) setEarlier((now) => new Map([...now, ...next.plan.catalog.map((e): [string, string] => [e.id, e.name])]));
      const id = next?.id ?? null;
      if (!store || writing.current?.id === id) return;
      if (next === null && storedId !== null) withdrawn.set(storedId);
      // The trainer made the marked plan active again.
      if (next !== null && withdrawn.get() === id) withdrawn.set(null);
      const mine = { id };
      writing.current = mine;
      store
        .savePlan(next)
        .then(() => {
          // A write queued after this one decides the marker.
          if (writing.current === mine) withdrawn.set(null);
          setStoredId(id);
        })
        .catch((e: unknown) => console.warn("bend: the trainer's plan was not stored on this device.", e))
        .finally(() => {
          if (writing.current === mine) writing.current = null;
        });
    },
    [store, storedId],
  );

  /** Starts the next session. A plan `held` for after the last workout applies first, so the new one runs on it. */
  const startNext = useCallback(
    (held: { readonly plan: ActivePlan | null } | null) => {
      if (phase.kind !== "week" && phase.kind !== "finished") return;
      savingNow.current = false;
      if (held) applyPlan(held.plan);
      try {
        setPhase({ kind: "active", history: phase.history, workout: fresh(phase.history, held ? (held.plan?.plan ?? fallbackPlan) : applied) });
      } catch {
        // The engine refuses the history (the clock moved back past a session): This Week renders again and shows why.
        setPhase({ kind: "week", history: phase.history });
      }
    },
    [phase, applied, applyPlan],
  );

  /** Back to this week. With sets logged, the way out is Finish early. */
  const home = useCallback(() => {
    // While a save runs, its first set may be on its way to disk. A finished session
    // is already stored, so going back to This Week is always ok.
    if (phase.kind !== "finished" && (saving || savingNow.current)) return;
    if (phase.kind === "finished" || (phase.kind === "active" && phase.workout.logged.length === 0)) setPhase({ kind: "week", history: phase.history });
  }, [phase, saving]);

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
        // Applied to the phase as it is now, since the screen may have moved on while the import ran. A workout with
        // nothing logged is prescribed again, unless a save is still on its way: its first set may already be stored.
        setPhase((now) => {
          if (now.kind === "loading" || now.kind === "failed") return now;
          if (now.kind !== "active" || now.workout.logged.length > 0 || savingNow.current) return { ...now, history };
          try {
            return { kind: "active", history, workout: fresh(history, planNow.current) };
          } catch {
            // The engine refuses the history (the clock moved back past a session): This Week shows why.
            return { kind: "week", history };
          }
        });
        const skipped = duplicates > 0 ? `, ${duplicates} already here` : "";
        return { ok: true, message: `Imported ${added.length} session${added.length === 1 ? "" : "s"}${skipped}.` };
      } finally {
        importing.current = false;
      }
    },
    [store, phase],
  );

  return { store, phase, saving, saveError, log, roughNight, finish, startNext, home, exportFile, importFile, active, storedId, plan, week, nameOf, applyPlan };
};

import { useCallback, useEffect, useRef, useState } from "react";
import { nextSession } from "../../engine/prescribe.ts";
import type { ExerciseId, LoggedSession, LoggedSet, Plan } from "../../engine/types.ts";
import { mergeHistory, parseBackup, sessionKey, toBackup } from "../backup.ts";
import { devFixturePlan } from "../dev-fixture.ts";
import { plan as realPlan } from "../../plan/plan.ts";
import { openStore, type Store } from "../storage.ts";
import { today } from "../today.ts";
import { logSet, setRoughNight, startWorkout, toLoggedSession, type InProgress } from "../workout.ts";

/** The real split is still empty, so the dev fixture runs in development until it exists. */
const realSplitMissing = Object.values(realPlan.days).every((d) => d.blocks.length === 0);
export const usingFixture = import.meta.env.DEV && realSplitMissing;
export const activePlan: Plan = usingFixture ? devFixturePlan : realPlan;

/** The catalog name, or the id for a move the plan does not hold. */
export const nameOf = (id: ExerciseId): string => activePlan.catalog.find((e) => e.id === id)?.name ?? id;

/** History for the finished screen: current sessions, plus this one if it is not already there. */
export const historyWithSession = (history: readonly LoggedSession[], session: LoggedSession): readonly LoggedSession[] =>
  history.some((s) => sessionKey(s) === sessionKey(session)) ? history : [...history, session];

/**
 * The phase with the history a server read left stored. This Week and the finished screen show it and prescribe from it, in
 * its order, followed by any session on screen that it lacks, such as one saved while a history read failed. A workout in
 * progress keeps the history it started with, so new history only changes the next prescription. A read that gives the same
 * sessions in the same order changes nothing.
 */
export const withPulledHistory = (now: Phase, history: readonly LoggedSession[]): Phase => {
  if (now.kind !== "week" && now.kind !== "finished") return now;
  const pulled = new Set(history.map(sessionKey));
  const merged = [...history, ...now.history.filter((s) => !pulled.has(sessionKey(s)))];
  const same =
    merged.length === now.history.length &&
    merged.every((s, i) => {
      const shown = now.history[i];
      return shown !== undefined && sessionKey(s) === sessionKey(shown);
    });
  return same ? now : { ...now, history: merged };
};

export type Phase =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "week"; readonly history: readonly LoggedSession[] }
  | { readonly kind: "active"; readonly history: readonly LoggedSession[]; readonly workout: InProgress }
  | { readonly kind: "finished"; readonly history: readonly LoggedSession[]; readonly session: LoggedSession };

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

const fresh = (history: readonly LoggedSession[]): InProgress => startWorkout(nextSession(history, activePlan, today()), activePlan);

/**
 * Where the app is on load: a workout with sets logged today resumes, so a reload mid-set lands on the set; otherwise
 * this week. The engine checks the history first, so one it rejects shows the failed screen, not a blank page.
 */
const settle = (history: readonly LoggedSession[], saved: InProgress | null): Phase => {
  if (saved && saved.logged.length > 0 && saved.prescription.date === today()) return { kind: "active", history, workout: saved };
  nextSession(history, activePlan, today());
  return { kind: "week", history };
};

export const useSession = () => {
  const [store, setStore] = useState<Store | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [saveError, setSaveError] = useState<string | null>(null);
  const failed = (what: string) => (e: unknown) =>
    setSaveError(`${what} was not saved: ${e instanceof Error ? e.message : String(e)}. Try again before closing the app.`);

  useEffect(() => {
    let live = true;
    (async () => {
      const s = await openStore();
      const [stored, saved] = await Promise.all([s.loadHistory(), s.loadInProgress()]);
      // A workout left unfinished on an earlier day is that day's session: save it, then start today fresh.
      const leftover = saved && saved.prescription.date !== today() ? toLoggedSession(saved) : null;
      if (leftover) await s.finishSession(leftover);
      const history = leftover ? await s.loadHistory() : stored;
      if (!live) return;
      setStore(s);
      setPhase(settle(history, saved));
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
  // The latest pulled history, for the way back from a workout that a read landed during.
  const pulled = useRef<readonly LoggedSession[]>([]);
  const adoptHistory = useCallback((history: readonly LoggedSession[]) => {
    pulled.current = history;
    setPhase((now) => withPulledHistory(now, history));
  }, []);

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
      setPhase({ kind: "finished", history: result.history, session });
      return true;
    }
    if (result.committed) {
      // The session is stored; the history read failed. Stay on the finished
      // screen with the session we just saved, and keep updates blocked.
      setSaveError(null);
      setPhase((now) => {
        const history = now.kind === "loading" || now.kind === "failed" ? [] : now.history;
        return { kind: "finished", history: historyWithSession(history, session), session };
      });
      return true;
    }
    failed("The session")(result.error);
    return false;
  }, [store, phase, saving]);

  const startNext = useCallback(() => {
    if (phase.kind !== "week" && phase.kind !== "finished") return;
    savingNow.current = false;
    try {
      setPhase({ kind: "active", history: phase.history, workout: fresh(phase.history) });
    } catch {
      // The engine refuses the history (the clock moved back past a session): This Week renders again and shows why.
      setPhase({ kind: "week", history: phase.history });
    }
  }, [phase]);

  /** Back to this week. With sets logged, the way out is Finish early. */
  const home = useCallback(() => {
    // While a save runs, its first set may be on its way to disk. A finished session
    // is already stored, so going back to This Week is always ok.
    if (phase.kind !== "finished" && (saving || savingNow.current)) return;
    if (phase.kind === "finished" || (phase.kind === "active" && phase.workout.logged.length === 0)) {
      setPhase(withPulledHistory({ kind: "week", history: phase.history }, pulled.current));
    }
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
            return { kind: "active", history, workout: fresh(history) };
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

  return { store, phase, saving, saveError, log, roughNight, finish, startNext, home, exportFile, importFile, adoptHistory };
};

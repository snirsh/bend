import { describe, expect, test } from "bun:test";
import type { LoggedSession } from "../../src/engine/types.ts";
import { changeWorkout, finishLoggedSession, historyWithSession, importSessions, withPulledHistory, type Phase } from "../../src/app/ui/useSession.ts";
import { logSet, startWorkout, type InProgress } from "../../src/app/workout.ts";
import { nextSession } from "../../src/engine/prescribe.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";

const logged = session(day(0), "A", [ex(ids.bench, same(1, 60, 8, 2))]);

test("a history read that fails after the session is stored keeps later updates from saving the workout", async () => {
  let saved = 0;
  const store = {
    finishSession: async () => undefined,
    loadHistory: async () => {
      throw new Error("history read failed");
    },
  };
  const guard = { current: false };
  const result = await finishLoggedSession(store, logged, guard, { current: [] });
  expect(result).toEqual({ ok: false, committed: true, error: expect.any(Error) });
  expect(guard.current).toBe(true);
  // Same check `update` uses: a Rough-night toggle or log must not write.
  if (!guard.current) saved += 1;
  expect(saved).toBe(0);
});

test("a finish that never stores the session clears the guard so the workout can be saved again", async () => {
  const store = {
    finishSession: async () => {
      throw new Error("finish failed");
    },
    loadHistory: async () => {
      throw new Error("should not load");
    },
  };
  const guard = { current: false };
  const result = await finishLoggedSession(store, logged, guard, { current: [] });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.committed).toBe(false);
  expect(guard.current).toBe(false);
});

test("a failed history read after finish keeps sessions imported while the save was pending", () => {
  const prior = session(day(0), "A", [ex(ids.bench, same(1, 60, 8, 2))]);
  const imported = session(day(1), "B", [ex(ids.row, same(1, 40, 8, 1))]);
  const finished = session(day(2), "C", [ex(ids.squat, same(1, 20, 12, 0))]);
  expect(historyWithSession([prior, imported], finished)).toEqual([prior, imported, finished]);
  expect(historyWithSession([prior, imported, finished], finished)).toEqual([prior, imported, finished]);
});

test("after a finish, the way back keeps the order the finish read, not an older pull's", async () => {
  // Two sessions on one date: another tab's read stored B before A, after this tab's last pull saw A then B.
  const a = session(day(3), "A", [ex(ids.bench, same(1, 60, 8, 2))]);
  const b = session(day(3), "B", [ex(ids.squat, same(1, 80, 8, 2))]);
  const finished = session(day(4), "C", [ex(ids.rdl, same(1, 100, 6, 2))]);
  const store = { finishSession: async () => undefined, loadHistory: async () => [b, a, finished] };
  const pulled: { current: readonly LoggedSession[] } = { current: [a, b] };
  const result = await finishLoggedSession(store, finished, { current: false }, pulled);
  if (!result.ok) throw new Error("finish failed");
  // home(): back to This Week from the finished screen.
  const week: Phase = { kind: "week", history: result.history };
  expect(withPulledHistory(week, pulled.current)).toEqual({ kind: "week", history: [b, a, finished] });
});

test("a change shows at once: the phase comes back with it while its write has not committed", () => {
  const workout = startWorkout(nextSession([], fixturePlan, day(0)), fixturePlan);
  const now: Phase = { kind: "active", history: [], workout };
  const writes: InProgress[] = [];
  const next = changeWorkout(
    now,
    (w) => logSet(w, { weight: 60, reps: 8, rir: 2 }),
    (w) => {
      writes.push(w);
      return new Promise(() => undefined);
    },
  );
  expect(next.kind === "active" && next.workout.logged).toEqual([{ weight: 60, reps: 8, rir: 2 }]);
  expect(writes).toEqual([next.kind === "active" ? next.workout : workout]);
});

test("with no workout on screen a change does nothing and writes nothing", () => {
  const week: Phase = { kind: "week", history: [] };
  let writes = 0;
  expect(
    changeWorkout(
      week,
      (w) => w,
      () => (writes += 1),
    ),
  ).toBe(week);
  expect(writes).toBe(0);
});

describe("importSessions", () => {
  const earlier = session(day(0), "A", [ex(ids.bench, same(1, 60, 8, 2))]);
  const later = session(day(2), "B", [ex(ids.squat, same(1, 80, 8, 2))]);

  test("a history read that fails after the sessions are stored still reports them stored, with the merged history", async () => {
    let reads = 0;
    const store = {
      loadHistory: async () => {
        reads += 1;
        if (reads > 1) throw new Error("history read failed");
        return [later];
      },
      addSessions: async (sessions: readonly LoggedSession[]) => sessions.length,
    };
    expect(await importSessions(store, [earlier])).toEqual({ history: [earlier, later], stored: 1 });
  });

  test("a session another tab stored after the first read counts as already here", async () => {
    const store = { loadHistory: async () => [], addSessions: async () => 0 };
    expect((await importSessions(store, [earlier])).stored).toBe(0);
  });

  test("a write that fails rejects, so the session is reported unsaved", async () => {
    const store = {
      loadHistory: async () => [],
      addSessions: async () => {
        throw new Error("write failed");
      },
    };
    expect(importSessions(store, [earlier])).rejects.toThrow("write failed");
  });
});

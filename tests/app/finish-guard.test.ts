import { expect, test } from "bun:test";
import type { LoggedSession } from "../../src/engine/types.ts";
import { finishLoggedSession, historyWithSession, withPulledHistory, type Phase } from "../../src/app/ui/useSession.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";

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

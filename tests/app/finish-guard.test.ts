import { expect, test } from "bun:test";
import { finishLoggedSession, historyWithSession } from "../../src/app/ui/useSession.ts";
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
  const result = await finishLoggedSession(store, logged, guard);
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
  const result = await finishLoggedSession(store, logged, guard);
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

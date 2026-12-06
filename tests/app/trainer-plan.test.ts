import { describe, expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { Screen } from "../../src/app/auto-update.ts";
import { openStore } from "../../src/app/storage.ts";
import { parseFeedActivePlan, planUpdate, weekOf, type ActivePlan } from "../../src/app/trainer-plan.ts";
import { DEFAULT_WEEK } from "../../src/plan/week.ts";

/** A generic two-move plan, as plan_revisions.plan holds it. */
const enginePlan = (squat = "Goblet squat") => ({
  catalog: [
    { id: "goblet-squat", name: squat, equipment: "dumbbell", category: "compound", repRange: { min: 8, max: 12 }, sets: 3 },
    { id: "push-up", name: "Push-up", equipment: "machine", category: "compound", repRange: { min: 10, max: 15 }, sets: 2 },
  ],
  days: {
    A: { letter: "A", blocks: [{ kind: "superset", exercises: ["goblet-squat", "push-up"] }] },
    B: { letter: "B", blocks: [{ kind: "straight", exercise: "goblet-squat" }] },
    C: { letter: "C", blocks: [{ kind: "straight", exercise: "push-up" }] },
  },
  bridgeSwaps: [],
});

/** The feed's activePlan: a whole plan_revisions row as server/trainer.ts builds it. */
const revision = (over: Record<string, unknown> = {}) => ({
  id: "rev-1",
  author: "trainer",
  status: "active",
  reason: "Synthetic plan.",
  basedOn: "rev-0",
  effectiveWeek: null,
  trainingDays: [0, 2, 4],
  slotsPerWeek: 3,
  plan: { ...enginePlan(), minSessionsPerWeek: 3 },
  createdAt: "2026-01-04T12:00:00.000Z",
  ...over,
});

const feed = (activePlan: unknown) => ({ activePlan, pendingProposals: [], notes: [], openQuestions: [] });

const parsed = (over: Record<string, unknown> = {}): ActivePlan => {
  const plan = parseFeedActivePlan(feed(revision(over)));
  if (!plan) throw new Error("the fixture revision should parse");
  return plan;
};

/** Malformed plans warn once each; the tests below assert on what is returned. */
const quietly = async <T>(run: () => T | Promise<T>): Promise<T> => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    return await run();
  } finally {
    warn.mockRestore();
  }
};

describe("parseFeedActivePlan", () => {
  test("keeps the trainer's plan with its moves, days and week settings", () => {
    const plan = parsed();
    expect(plan.id).toBe("rev-1");
    expect(plan.plan.catalog.map((e) => e.name)).toEqual(["Goblet squat", "Push-up"]);
    const blocks: unknown = plan.plan.days.A.blocks;
    expect(blocks).toEqual([{ kind: "superset", exercises: ["goblet-squat", "push-up"] }]);
    expect(weekOf(plan)).toEqual({ trainingDays: [0, 2, 4], slotsPerWeek: 3, minSessionsPerWeek: 3 });
  });

  test("a plan with no minimum keeps the default minimum", () => {
    expect(weekOf(parsed({ plan: enginePlan(), slotsPerWeek: 4 }))).toEqual({
      trainingDays: [0, 2, 4],
      slotsPerWeek: 4,
      minSessionsPerWeek: DEFAULT_WEEK.minSessionsPerWeek,
    });
  });

  test("null when the trainer has no active plan", () => {
    expect(parseFeedActivePlan(feed(null))).toBeNull();
  });

  test("undefined, so the plan on the device stays, when the body does not say", () => {
    expect(parseFeedActivePlan(null)).toBeUndefined();
    expect(parseFeedActivePlan([])).toBeUndefined();
    expect(parseFeedActivePlan({ notes: [] })).toBeUndefined();
  });

  const malformed: Record<string, Record<string, unknown>> = {
    "a day naming a move the catalog lacks": {
      plan: { ...enginePlan(), days: { ...enginePlan().days, C: { letter: "C", blocks: [{ kind: "straight", exercise: "row" }] } } },
    },
    "a plan missing a day": { plan: { ...enginePlan(), days: { A: enginePlan().days.A, B: enginePlan().days.B } } },
    "a plan with a key the engine does not know": { plan: { ...enginePlan(), extra: true } },
    "a minimum out of range": { plan: { ...enginePlan(), minSessionsPerWeek: 9 } },
    "no training days": { trainingDays: [] },
    "Friday as a training day": { trainingDays: [0, 5] },
    "a repeated training day": { trainingDays: [1, 1] },
    "slots out of range": { slotsPerWeek: 0 },
    "no id": { id: "" },
    "an id that is not text": { id: 7 },
    "training days that are not a list": { trainingDays: "0,2,4" },
    "no plan": { plan: undefined },
  };
  for (const [name, over] of Object.entries(malformed)) {
    test(`ignores ${name}`, async () => {
      expect(await quietly(() => parseFeedActivePlan(feed(revision(over))))).toBeUndefined();
    });
  }

  test("ignores an activePlan that is not an object", async () => {
    expect(await quietly(() => parseFeedActivePlan(feed("rev-1")))).toBeUndefined();
  });
});

describe("planUpdate", () => {
  const first = parsed();
  const second = parsed({ id: "rev-2", plan: enginePlan("Split squat") });
  const between: readonly Screen[] = ["week", "preview", "progress", "session"];
  const holding: readonly Screen[] = ["loading", "failed", "sign-in", "setup", "active", "finished"];

  test("a new plan lands at once on a screen between workouts", () => {
    for (const screen of between) expect(planUpdate(first, "rev-1", second, screen)).toEqual({ plan: second });
    expect(planUpdate(null, null, first, "week")).toEqual({ plan: first });
  });

  test("a new plan waits through the workout, its finished screen and loading, then lands on This Week", () => {
    for (const screen of holding) expect(planUpdate(first, "rev-1", second, screen)).toBeNull();
    expect(planUpdate(first, "rev-1", second, "week")).toEqual({ plan: second });
  });

  test("a successful read with no active plan clears to the built-in plan, also only between workouts", () => {
    expect(planUpdate(first, "rev-1", null, "week")).toEqual({ plan: null });
    expect(planUpdate(first, "rev-1", null, "active")).toBeNull();
    expect(planUpdate(null, null, null, "week")).toBeNull();
  });

  test("the same revision read again changes nothing", () => {
    expect(planUpdate(first, "rev-1", parsed(), "week")).toBeNull();
  });

  test("an answer already shown is written again while the device holds another, so a failed write is retried", () => {
    expect(planUpdate(null, "rev-1", null, "week")).toEqual({ plan: null });
    expect(planUpdate(first, null, parsed(), "week")).toEqual({ plan: parsed() });
    expect(planUpdate(null, "rev-1", null, "active")).toBeNull();
  });

  test("no answer, a failed read or a malformed plan, keeps the plan shown", () => {
    expect(planUpdate(first, "rev-1", undefined, "week")).toBeNull();
    expect(planUpdate(null, null, undefined, "week")).toBeNull();
  });
});

describe("the plan stored on the device", () => {
  test("keeps the name of every move in each plan stored, after the plan changes or is cleared", async () => {
    const idb = new IDBFactory();
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(new Map());
    await (await openStore(idb)).savePlan(parsed());
    await (await openStore(idb)).savePlan(parsed({ id: "rev-2", plan: enginePlan("Split squat") }));
    await (await openStore(idb)).savePlan(null);
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(
      new Map([
        ["goblet-squat", "Split squat"],
        ["push-up", "Push-up"],
      ]),
    );
  });

  test("a new store has none", async () => {
    expect(await (await openStore(new IDBFactory())).loadPlan()).toBeNull();
  });

  test("the plan stored loads back the same after reopening, and null removes it", async () => {
    const idb = new IDBFactory();
    const plan = parsed();
    await (await openStore(idb)).savePlan(plan);
    expect(await (await openStore(idb)).loadPlan()).toEqual(plan);

    const replaced = parsed({ id: "rev-2", plan: enginePlan("Split squat") });
    await (await openStore(idb)).savePlan(replaced);
    expect(await (await openStore(idb)).loadPlan()).toEqual(replaced);

    await (await openStore(idb)).savePlan(null);
    expect(await (await openStore(idb)).loadPlan()).toBeNull();
  });

  test("a stored value that no longer parses loads as none, and the rest of the store still works", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.savePlan(parsed());
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open("bend");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction("state", "readwrite");
      tx.objectStore("state").put({ id: "rev-1", plan: { catalog: "nope" } }, "activePlan");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    raw.close();
    expect(await quietly(() => store.loadPlan())).toBeNull();
    expect(await store.loadHistory()).toEqual([]);
  });
});

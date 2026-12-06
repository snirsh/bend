import { describe, expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { Screen } from "../../src/app/auto-update.ts";
import { openStore } from "../../src/app/storage.ts";
import { parseFeedActivePlan, planToStart, showsLatest, weekOf, type ActivePlan, type LastAnswer } from "../../src/app/trainer-plan.ts";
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

const first = parsed();
const second = parsed({ id: "rev-2", plan: enginePlan("Split squat") });

describe("showsLatest", () => {
  const between: readonly Screen[] = ["week", "preview", "progress", "session"];
  const holding: readonly Screen[] = ["loading", "failed", "sign-in", "setup", "active", "finished"];

  test("another plan shows at once on a screen between workouts, and so does no plan", () => {
    for (const screen of between) expect(showsLatest(first, second, screen)).toBe(true);
    expect(showsLatest(null, first, "week")).toBe(true);
    expect(showsLatest(first, null, "week")).toBe(true);
  });

  test("it waits through the workout, its finished screen and loading", () => {
    for (const screen of holding) expect(showsLatest(first, second, screen)).toBe(false);
  });

  test("the same revision read again changes nothing", () => {
    expect(showsLatest(first, parsed(), "week")).toBe(false);
    expect(showsLatest(null, null, "week")).toBe(false);
  });
});

const rawDb = (idb: IDBFactory) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = idb.open("bend");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });

const putRaw = async (idb: IDBFactory, value: unknown) => {
  const raw = await rawDb(idb);
  await new Promise<void>((resolve, reject) => {
    const tx = raw.transaction("state", "readwrite");
    tx.objectStore("state").put(value, "trainerPlan");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  raw.close();
};

describe("the plan stored on the device", () => {
  test("a new store has none", async () => {
    expect(await (await openStore(new IDBFactory())).loadPlan()).toBeNull();
  });

  test("each read's answer replaces the last, and loads back after reopening", async () => {
    const idb = new IDBFactory();
    await (await openStore(idb)).recordPlan(second);
    expect(await (await openStore(idb)).loadPlan()).toEqual(second);
    await (await openStore(idb)).recordPlan(first);
    expect(await (await openStore(idb)).loadPlan()).toEqual(first);
    await (await openStore(idb)).recordPlan(null);
    expect(await (await openStore(idb)).loadPlan()).toBeNull();
  });

  test("a plan read after a read with none, however late that one came, is stored again", async () => {
    const store = await openStore(new IDBFactory());
    await store.recordPlan(first);
    await store.recordPlan(null);
    await store.recordPlan(first);
    expect(await store.loadPlan()).toEqual(first);
  });

  test("keeps the name of every move in each plan stored, after the plan changes or is withdrawn", async () => {
    const idb = new IDBFactory();
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(new Map());
    await (await openStore(idb)).recordPlan(first);
    await (await openStore(idb)).recordPlan(second);
    await (await openStore(idb)).recordPlan(null);
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(
      new Map([
        ["goblet-squat", "Split squat"],
        ["push-up", "Push-up"],
      ]),
    );
  });

  test("a stored value that no longer parses fails to load, unlike none, and the next read's answer replaces it", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await putRaw(idb, { kind: "plan", plan: { id: "rev-1", plan: { catalog: "nope" } } });
    expect(
      await quietly(() =>
        store.loadPlan().then(
          () => "loaded",
          () => "failed",
        ),
      ),
    ).toBe("failed");
    await store.recordPlan(first);
    expect(await store.loadPlan()).toEqual(first);
    expect(await store.loadHistory()).toEqual([]);
  });
});

describe("planToStart", () => {
  const answered = (plan: ActivePlan | null, written = Promise.resolve(true)): LastAnswer => ({ plan, written });

  test("starts on an answer still being written", async () => {
    const store = await openStore(new IDBFactory());
    await store.recordPlan(first);
    const last = answered(
      second,
      store.recordPlan(second).then(() => true),
    );
    expect(
      await planToStart(
        () => last,
        () => store.loadPlan(),
      ),
    ).toEqual(second);
  });

  test("starts on a later answer another tab stored, a plan or none, not the one this tab last read", async () => {
    const idb = new IDBFactory();
    const [tab, otherTab] = [await openStore(idb), await openStore(idb)];
    await tab.recordPlan(first);
    const mine = answered(first);
    await otherTab.recordPlan(second);
    expect(
      await planToStart(
        () => mine,
        () => tab.loadPlan(),
      ),
    ).toEqual(second);
    await otherTab.recordPlan(null);
    expect(
      await planToStart(
        () => mine,
        () => tab.loadPlan(),
      ),
    ).toBeNull();
  });

  test("starts on an answer that lands while the store is read, not the older one stored", async () => {
    const store = await openStore(new IDBFactory());
    await store.recordPlan(first);
    let last = answered(first);
    const read = async () => {
      const stored = await store.loadPlan();
      last = answered(second);
      return stored;
    };
    expect(await planToStart(() => last, read)).toEqual(second);
  });

  test("starts on the last answer read when its write failed, or the stored plan cannot be read", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.recordPlan(first);
    expect(
      await planToStart(
        () => answered(second, Promise.resolve(false)),
        () => store.loadPlan(),
      ),
    ).toEqual(second);
    await putRaw(idb, { kind: "plan", plan: { id: "rev-9" } });
    expect(
      await quietly(() =>
        planToStart(
          () => answered(second),
          () => store.loadPlan(),
        ),
      ),
    ).toEqual(second);
  });
});

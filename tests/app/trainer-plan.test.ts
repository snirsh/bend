import { describe, expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { Screen } from "../../src/app/auto-update.ts";
import { openStore } from "../../src/app/storage.ts";
import { parseFeedActivePlan, showsLatest, weekOf, type ActivePlan } from "../../src/app/trainer-plan.ts";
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
    "a createdAt that is not a time": { createdAt: "soon" },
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
// A later revision, as the server orders them: by createdAt, then id.
const second = parsed({ id: "rev-2", createdAt: "2026-01-05T12:00:00.000Z", plan: enginePlan("Split squat") });

describe("showsLatest", () => {
  const between: readonly Screen[] = ["week", "preview", "progress", "session"];
  const holding: readonly Screen[] = ["loading", "failed", "sign-in", "setup", "active", "finished"];

  test("a newer plan shows at once on a screen between workouts, and so does no plan", () => {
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

describe("the plan stored on the device", () => {
  test("a new store has none", async () => {
    expect(await (await openStore(new IDBFactory())).loadPlan()).toBeNull();
  });

  test("a plan a feed read gives loads back the same after reopening, and a read with none removes it", async () => {
    const idb = new IDBFactory();
    expect(await (await openStore(idb)).offerPlan(first)).toEqual(first);
    expect(await (await openStore(idb)).loadPlan()).toEqual(first);
    expect(await (await openStore(idb)).offerPlan(second)).toEqual(second);
    expect(await (await openStore(idb)).loadPlan()).toEqual(second);
    expect(await (await openStore(idb)).offerPlan(null)).toBeNull();
    expect(await (await openStore(idb)).loadPlan()).toBeNull();
  });

  test("an older revision, as from a tab that read the feed earlier, never replaces a newer one", async () => {
    const idb = new IDBFactory();
    const [tab, olderTab] = [await openStore(idb), await openStore(idb)];
    await tab.offerPlan(second);
    expect(await olderTab.offerPlan(first)).toEqual(second);
    expect(await (await openStore(idb)).loadPlan()).toEqual(second);
  });

  test("a read with no plan removes the stored one even from a store that never read it, as after a failed startup read", async () => {
    const idb = new IDBFactory();
    await (await openStore(idb)).offerPlan(first);
    expect(await (await openStore(idb)).offerPlan(null)).toBeNull();
    expect(await (await openStore(idb)).loadPlan()).toBeNull();
  });

  test("after a plan is withdrawn, only a newer revision is stored again", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.offerPlan(first);
    await store.offerPlan(null);
    expect(await store.offerPlan(first)).toBeNull();
    expect(await store.offerPlan(second)).toEqual(second);
  });

  test("answers written back to back settle on the last one, whichever way round", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.offerPlan(first);
    await Promise.all([store.offerPlan(second), store.offerPlan(null)]);
    expect(await store.loadPlan()).toBeNull();
    const other = await openStore(new IDBFactory());
    await Promise.all([other.offerPlan(null), other.offerPlan(second)]);
    expect(await other.loadPlan()).toEqual(second);
  });

  test("between revisions created at the same time, the larger id is the newer, as the server orders them", async () => {
    const twin = parsed({ id: "rev-2" });
    const store = await openStore(new IDBFactory());
    await store.offerPlan(twin);
    expect(await store.offerPlan(first)).toEqual(twin);
    const other = await openStore(new IDBFactory());
    await other.offerPlan(first);
    expect(await other.offerPlan(twin)).toEqual(twin);
  });

  test("revisions compare by time, whatever offset their timestamp is written with", async () => {
    const store = await openStore(new IDBFactory());
    const later = parsed({ id: "rev-2", createdAt: "2026-01-05T13:00:00.000Z" });
    await store.offerPlan(later);
    // 12:00 UTC, written as 14:00 at +02:00: older, though its text sorts after "13:00".
    expect(await store.offerPlan(parsed({ id: "rev-3", createdAt: "2026-01-05T14:00:00+02:00" }))).toEqual(later);
  });

  test("keeps the name of every move in each plan stored, after the plan changes or is withdrawn", async () => {
    const idb = new IDBFactory();
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(new Map());
    await (await openStore(idb)).offerPlan(first);
    await (await openStore(idb)).offerPlan(second);
    await (await openStore(idb)).offerPlan(null);
    expect(await (await openStore(idb)).loadPlanNames()).toEqual(
      new Map([
        ["goblet-squat", "Split squat"],
        ["push-up", "Push-up"],
      ]),
    );
  });

  test("a stored value that no longer parses loads as none, and the next read's plan replaces it", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const raw = await rawDb(idb);
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction("state", "readwrite");
      tx.objectStore("state").put({ kind: "plan", plan: { id: "rev-1", plan: { catalog: "nope" } } }, "trainerPlan");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    raw.close();
    expect(await quietly(() => store.loadPlan())).toBeNull();
    expect(await quietly(() => store.offerPlan(first))).toEqual(first);
    expect(await store.loadHistory()).toEqual([]);
  });

  test("a stored withdrawal with a time that does not parse does not hold back the next plan", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const raw = await rawDb(idb);
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction("state", "readwrite");
      tx.objectStore("state").put({ kind: "none", after: { id: "rev-9", createdAt: "soon" } }, "trainerPlan");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    raw.close();
    expect(await store.offerPlan(first)).toEqual(first);
  });
});

import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { nextSession } from "../../src/engine/index.ts";
import type { LoggedSession } from "../../src/engine/types.ts";
import { sessionKey } from "../../src/app/backup.ts";
import { openStore, StaleWorkout } from "../../src/app/storage.ts";
import { UnreadableWorkout } from "../../src/app/saved-workout.ts";
import { logSet, startWorkout, toLoggedSession } from "../../src/app/workout.ts";
import savedV1 from "../fixtures/in-progress-v1.json";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";

const a0 = session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
const b2 = session(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))], ["rough-night"]);
const c4 = session(day(4), "C", [ex(ids.curl, same(2, 30, 12, 1))]);

const workout = () => startWorkout(nextSession([], fixturePlan, day(6)), fixturePlan);

describe("storage", () => {
  test("a new store has no history and no workout in progress", async () => {
    const store = await openStore(new IDBFactory());
    expect(await store.loadHistory()).toEqual([]);
    expect(await store.loadInProgress()).toBeNull();
  });

  test("sessions load back in the order they were added, after reopening", async () => {
    const idb = new IDBFactory();
    const first = await openStore(idb);
    await first.addSessions([a0]);
    await first.addSessions([c4, b2]);
    const reopened = await openStore(idb);
    expect(await reopened.loadHistory()).toEqual([a0, c4, b2]);
  });

  test("the workout in progress is saved, replaced and cleared", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const started = workout();
    await store.saveInProgress(started);
    expect(await (await openStore(idb)).loadInProgress()).toEqual(started);

    const oneSet = logSet(started, { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(oneSet);
    expect(await store.loadInProgress()).toEqual(oneSet);

    await store.clearInProgress();
    expect(await store.loadInProgress()).toBeNull();
  });

  /** Writes `record` as the workout in progress straight to the database, as an older or newer app would have. */
  const storeRaw = async (idb: IDBFactory, record: unknown) => {
    await openStore(idb);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open("bend");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const raw = () =>
      new Promise<unknown>((resolve, reject) => {
        const get = db.transaction("state").objectStore("state").get("inProgress");
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite");
      tx.objectStore("state").put(record, "inProgress");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return raw;
  };

  test("a version 1 workout loads as version 2 with every set it logged", async () => {
    const idb = new IDBFactory();
    await storeRaw(idb, savedV1);
    const loaded = await (await openStore(idb)).loadInProgress();
    expect(loaded).toMatchObject({ version: 2, dropped: [], logged: savedV1.logged, order: savedV1.order, plan: savedV1.plan, tags: ["rough-night"] });
  });

  test("a workout this app cannot read rejects the load and stays stored as it was", async () => {
    const idb = new IDBFactory();
    const newer = { ...savedV1, version: 3 };
    const raw = await storeRaw(idb, newer);
    await expect((await openStore(idb)).loadInProgress()).rejects.toBeInstanceOf(UnreadableWorkout);
    expect(await raw()).toEqual(newer);
  });

  test("a workout on a trainer plan with a week minimum, saved and loaded, resumes with its plan", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const trainerPlan = { ...fixturePlan, minSessionsPerWeek: 2 };
    const started = logSet(startWorkout(nextSession([], trainerPlan, day(6)), trainerPlan), { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(started);
    const loaded = await (await openStore(idb)).loadInProgress();
    expect(loaded?.logged).toEqual(started.logged);
    expect(loaded?.plan).toEqual(fixturePlan);
  });

  test("a version 1 workout saved on a trainer plan with a week minimum still reads", async () => {
    const idb = new IDBFactory();
    await storeRaw(idb, { ...savedV1, plan: { ...savedV1.plan, minSessionsPerWeek: 3 } });
    expect((await (await openStore(idb)).loadInProgress())?.logged).toEqual(savedV1.logged);
  });

  test("a save given the workout it expects writes only over that one, and keeps what another tab saved since", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const started = workout();
    await store.saveInProgress(started, null);
    const oneSet = logSet(started, { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(oneSet, started);
    // Another tab logs a second set; this tab, still on one set, takes it back.
    const twoSets = logSet(oneSet, { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(twoSets);
    await expect(store.saveInProgress(started, oneSet)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await store.loadInProgress()).toEqual(twoSets);
    // A trainer plan's snapshot keeps its week minimum, which loading leaves out: the comparison is on the lifter's changes,
    // so the loaded copy still matches what is stored.
    const onTrainerPlan = { ...oneSet, plan: { ...fixturePlan, minSessionsPerWeek: 2 } };
    await store.saveInProgress(onTrainerPlan);
    const loaded = await store.loadInProgress();
    if (!loaded) throw new Error("expected a workout");
    expect(JSON.stringify(loaded)).not.toBe(JSON.stringify(onTrainerPlan));
    await store.saveInProgress(oneSet, loaded);
    await expect(store.saveInProgress(started, null)).rejects.toBeInstanceOf(StaleWorkout);
  });

  test("a newer app's saved workout is never written over or removed, even when its sets match", async () => {
    const idb = new IDBFactory();
    const started = workout();
    const raw = await storeRaw(idb, { ...started, version: 3 });
    const store = await openStore(idb);
    await expect(store.saveInProgress(logSet(started, { weight: 60, reps: 8, rir: 2 }), started)).rejects.toBeInstanceOf(StaleWorkout);
    await expect(store.discardIfStill(started)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await raw()).toEqual({ ...started, version: 3 });
  });

  test.each([
    ["a number", 42],
    ["a string", "workout"],
    ["an array", []],
    ["a damaged record's remains", [{ logged: [] }]],
  ])("a stored value that is not a workout (%s) is not taken for none: it is never written over or removed", async (_label, value) => {
    const idb = new IDBFactory();
    const raw = await storeRaw(idb, value);
    const store = await openStore(idb);
    await expect(store.saveInProgress(workout(), null)).rejects.toBeInstanceOf(StaleWorkout);
    await expect(store.discardIfStill(null)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await raw()).toEqual(value);
  });

  test("a finish given the workout it expects stores nothing when another tab changed it since", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const oneSet = logSet(workout(), { weight: 60, reps: 8, rir: 2 });
    const twoSets = logSet(oneSet, { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(twoSets);
    const stale = toLoggedSession(oneSet);
    if (!stale) throw new Error("expected a session");
    await expect(store.finishSession(stale, oneSet)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await store.loadHistory()).toEqual([]);
    expect(await store.loadInProgress()).toEqual(twoSets);
    const current = toLoggedSession(twoSets);
    if (!current) throw new Error("expected a session");
    await store.finishSession(current, twoSets);
    expect(await store.loadHistory()).toEqual([current]);
    expect(await store.loadInProgress()).toBeNull();
  });

  test("leaving a workout discards it only while the stored one is still that workout, so another tab's set or skip stays", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const left = workout();
    const otherTabsSet = logSet(left, { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(otherTabsSet);
    await expect(store.discardIfStill(left)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await store.loadInProgress()).toEqual(otherTabsSet);
    const otherTabsSkip = { ...left, order: left.order.slice(1), dropped: [{ kind: "skipped" as const, exerciseId: left.order[0]!.exerciseId }] };
    await store.saveInProgress(otherTabsSkip);
    await expect(store.discardIfStill(left)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await store.loadInProgress()).toEqual(otherTabsSkip);
    await store.saveInProgress(left);
    await store.discardIfStill(left);
    expect(await store.loadInProgress()).toBeNull();
    // Leaving with none stored as far as this tab knows: a workout another tab saved since stays.
    await store.discardIfStill(null);
    await store.saveInProgress(otherTabsSet);
    await expect(store.discardIfStill(null)).rejects.toBeInstanceOf(StaleWorkout);
    expect(await store.loadInProgress()).toEqual(otherTabsSet);
  });

  test("finishing adds the session and clears the workout in progress together", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.addSessions([a0]);
    const done = logSet(workout(), { weight: 60, reps: 8, rir: 2 });
    await store.saveInProgress(done);
    const finished = toLoggedSession(done)!;

    await store.finishSession(finished);
    const reopened = await openStore(idb);
    expect(await reopened.loadHistory()).toEqual([a0, finished]);
    expect(await reopened.loadInProgress()).toBeNull();
  });

  test("adding a session already stored, or twice in one call, stores it once and counts what it stored", async () => {
    const store = await openStore(new IDBFactory());
    expect(await store.addSessions([a0, a0])).toBe(1);
    expect(await store.addSessions([a0, b2])).toBe(1);
    expect(await store.addSessions([b2])).toBe(0);
    expect(await store.loadHistory()).toEqual([a0, b2]);
  });

  test("finishing the same session twice stores it once", async () => {
    const store = await openStore(new IDBFactory());
    await store.saveInProgress(workout());
    await store.finishSession(c4);
    await store.finishSession(c4);
    expect(await store.loadHistory()).toEqual([c4]);
  });

  test("when the session cannot be stored, the workout in progress is kept", async () => {
    const store = await openStore(new IDBFactory());
    const started = workout();
    await store.saveInProgress(started);
    const unstorable = { ...c4, tags: [() => "not cloneable"] } as unknown as LoggedSession;

    await expect(store.finishSession(unstorable)).rejects.toThrow();
    expect(await store.loadHistory()).toEqual([]);
    expect(await store.loadInProgress()).toEqual(started);
  });

  test("a new store has no synced keys", async () => {
    expect(await (await openStore(new IDBFactory())).loadSyncedKeys()).toEqual(new Set());
  });

  test("synced keys add up and stay after reopening", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.markSynced([sessionKey(a0)]);
    await store.markSynced([sessionKey(b2), sessionKey(c4)]);
    expect(await (await openStore(idb)).loadSyncedKeys()).toEqual(new Set([a0, b2, c4].map(sessionKey)));
  });

  test("marking a key twice, or nothing at all, changes nothing", async () => {
    const store = await openStore(new IDBFactory());
    await store.markSynced([sessionKey(a0), sessionKey(a0)]);
    await store.markSynced([sessionKey(a0)]);
    await store.markSynced([]);
    expect([...(await store.loadSyncedKeys())]).toEqual([sessionKey(a0)]);
  });

  test("two marks at once both land", async () => {
    const store = await openStore(new IDBFactory());
    await Promise.all([store.markSynced([sessionKey(a0)]), store.markSynced([sessionKey(b2)])]);
    expect(await store.loadSyncedKeys()).toEqual(new Set([a0, b2].map(sessionKey)));
  });

  test("marking sessions synced leaves the history and the workout in progress as they were", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    await store.addSessions([a0, b2]);
    const started = workout();
    await store.saveInProgress(started);
    await store.markSynced([sessionKey(a0), sessionKey(b2)]);
    const reopened = await openStore(idb);
    expect(await reopened.loadHistory()).toEqual([a0, b2]);
    expect(await reopened.loadInProgress()).toEqual(started);
  });
});

describe("writes started without waiting", () => {
  test("land in the order they start: the stored workout is the last one, and a finish started after them leaves none", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const started = workout();
    const one = logSet(started, { weight: 60, reps: 8, rir: 2 });
    const two = logSet(one, { weight: 60, reps: 7, rir: 1 });
    const writes = [store.saveInProgress(started), store.saveInProgress(one), store.saveInProgress(two)];
    await Promise.all(writes);
    expect(await (await openStore(idb)).loadInProgress()).toEqual(two);

    const three = logSet(two, { weight: 60, reps: 6, rir: 0 });
    const session = toLoggedSession(three);
    if (!session) throw new Error("expected a session");
    await Promise.all([store.saveInProgress(three), store.finishSession(session)]);
    const reopened = await openStore(idb);
    expect(await reopened.loadInProgress()).toBeNull();
    expect(await reopened.loadHistory()).toEqual([session]);
  });
});

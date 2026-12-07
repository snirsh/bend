import { describe, expect, test } from "bun:test";
import { parseBackup, sessionKey, toBackup } from "../../src/app/backup.ts";
import { addSet, effectsOf, readDraft, readSet, removeSet, type Draft } from "../../src/app/past-session.ts";
import { calendarDate } from "../../src/engine/dates.ts";
import { nextSession } from "../../src/engine/prescribe.ts";
import { exerciseId, type Exercise, type LoggedSession, type Plan, type SessionLetter } from "../../src/engine/types.ts";
import { setProblem } from "../../src/engine/validate.ts";
import { same } from "../fixtures/history.ts";

const squat = exerciseId("goblet-squat");
const pushUp = exerciseId("push-up");
const row = exerciseId("dumbbell-row");

const move = (id: ReturnType<typeof exerciseId>, name: string): Exercise => ({
  id,
  name,
  equipment: "dumbbell",
  category: "compound",
  repRange: { min: 8, max: 12 },
  sets: 2,
});
const dayOf = (letter: SessionLetter) => ({
  letter,
  blocks: [
    { kind: "straight" as const, exercise: squat },
    { kind: "straight" as const, exercise: pushUp },
    { kind: "straight" as const, exercise: row },
  ],
});
const plan: Plan = {
  catalog: [move(squat, "Goblet squat"), move(pushUp, "Push-up"), move(row, "Dumbbell row")],
  days: { A: dayOf("A"), B: dayOf("B"), C: dayOf("C") },
  bridgeSwaps: [],
};

/** Wednesday. */
const TODAY = calendarDate("2026-01-07");
const MONDAY = calendarDate("2026-01-05");
const FRIDAY_BEFORE = calendarDate("2026-01-02");

const logged = (date: string, letter: SessionLetter, weight: number, reps: number): LoggedSession => ({
  date: calendarDate(date),
  letter,
  exercises: [{ exerciseId: squat, sets: same(2, weight, reps, 2) }],
  tags: [],
});

const draft = (over: Partial<Draft> = {}): Draft => ({
  date: "2026-01-05",
  letter: "A",
  roughNight: false,
  moves: [{ exerciseId: squat, sets: [{ weight: 24, reps: 10, rir: 2 }] }],
  ...over,
});

describe("readSet", () => {
  test("says which field is still to pick, RIR included", () => {
    expect(readSet({ weight: null, reps: 10, rir: "2" })).toEqual({ ok: false, error: "Pick a weight to add this set." });
    expect(readSet({ weight: 24, reps: null, rir: "2" })).toEqual({ ok: false, error: "Pick reps to add this set." });
    expect(readSet({ weight: 24, reps: 10, rir: null })).toEqual({ ok: false, error: "Pick RIR to add this set." });
  });

  test("takes a set with every field picked, RIR as a number", () => {
    expect(readSet({ weight: 24.5, reps: 0, rir: "5" })).toEqual({ ok: true, set: { weight: 24.5, reps: 0, rir: 5 } });
  });

  test.each([0, -2, Number.NaN, Number.POSITIVE_INFINITY])("refuses a weight of %p", (weight) => {
    expect(readSet({ weight, reps: 10, rir: "2" })).toEqual({ ok: false, error: "Weight must be more than 0 kg." });
  });

  test("refuses exactly the weights parseBackup refuses", () => {
    for (const weight of [-1, 0, 0.01, 2, 24.5, 500, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect({ weight, ok: readSet({ weight, reps: 10, rir: "2" }).ok }).toEqual({ weight, ok: setProblem({ weight, reps: 10, rir: 2 }) === null });
    }
  });
});

describe("addSet and removeSet", () => {
  const first = { weight: 24, reps: 10, rir: 2 };
  const second = { weight: 26, reps: 8, rir: 1 };

  test("a move joins with its first set, and a later set of it goes under it", () => {
    const moves = addSet(addSet(addSet([], squat, first), pushUp, first), squat, second);
    expect(moves).toEqual([
      { exerciseId: squat, sets: [first, second] },
      { exerciseId: pushUp, sets: [first] },
    ]);
  });

  test("removing a set keeps the others, and removing a move's last set removes the move", () => {
    const moves = addSet(addSet(addSet([], squat, first), squat, second), pushUp, first);
    expect(removeSet(moves, squat, 0)).toEqual([
      { exerciseId: squat, sets: [second] },
      { exerciseId: pushUp, sets: [first] },
    ]);
    expect(removeSet(moves, pushUp, 0)).toEqual([{ exerciseId: squat, sets: [first, second] }]);
  });
});

describe("readDraft", () => {
  test("maps the form to the session Import backup would store", () => {
    const read = readDraft(draft({ letter: "B", roughNight: true }), TODAY);
    const session: LoggedSession = { date: MONDAY, letter: "B", exercises: [{ exerciseId: squat, sets: [{ weight: 24, reps: 10, rir: 2 }] }], tags: ["rough-night"] };
    expect(read).toEqual({ ok: true, session });
    const imported = parseBackup(JSON.stringify(toBackup([session], "2026-01-07T12:00:00.000Z")), TODAY);
    expect(imported.ok && imported.backup.sessions.map(sessionKey)).toEqual([sessionKey(session)]);
  });

  test("takes today", () => {
    expect(readDraft(draft({ date: TODAY }), TODAY).ok).toBe(true);
  });

  test.each([
    ["empty", "", "Pick the date of the session."],
    ["after today", "2026-01-08", "Pick today or an earlier date."],
    ["not a real day", "2026-02-30", "Pick a real date."],
  ])("refuses a date that is %s", (_, date, error) => {
    expect(readDraft(draft({ date }), TODAY)).toEqual({ ok: false, errors: { date: error } });
  });

  test("needs at least one move with a set, and says both errors at once", () => {
    expect(readDraft(draft({ moves: [] }), TODAY)).toEqual({ ok: false, errors: { sets: "Add at least one set." } });
    expect(readDraft(draft({ date: "", moves: [] }), TODAY)).toEqual({ ok: false, errors: { date: "Pick the date of the session.", sets: "Add at least one set." } });
  });

  test.each([
    [{ weight: 0, reps: 10, rir: 2 }, "weight must be a finite number > 0 kg"],
    [{ weight: 24, reps: 2.5, rir: 2 }, "reps must be an integer >= 0"],
    [{ weight: 24, reps: -1, rir: 2 }, "reps must be an integer >= 0"],
    [{ weight: 24, reps: 10, rir: 11 }, "RIR must be an integer 0-10"],
  ])("holds every set to parseBackup's bounds: %p", (set, error) => {
    const read = readDraft(draft({ moves: [{ exerciseId: squat, sets: [set] }] }), TODAY);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.errors.sets).toContain(error);
  });
});

describe("effectsOf", () => {
  const monday = logged("2026-01-05", "A", 24, 12);

  test("a session dated today marks today done and moves the rotation on", () => {
    const today = { ...logged("2026-01-07", "B", 26, 8), exercises: [{ exerciseId: squat, sets: same(2, 26, 8, 2) }] };
    const effects = effectsOf([monday], today, plan, TODAY);
    expect(effects.kind === "new" && effects.todayDone).toBe(true);
    expect(effects.kind === "new" && effects.nextLetter).toBe("C");
  });

  test("today is not news when today already has a session", () => {
    const effects = effectsOf([logged("2026-01-07", "A", 24, 12)], logged("2026-01-07", "B", 26, 8), plan, TODAY);
    expect(effects.kind === "new" && effects.todayDone).toBe(false);
  });

  test("a backfill before the last session leaves today and the rotation alone", () => {
    const effects = effectsOf([monday], logged("2026-01-02", "C", 22, 9), plan, TODAY);
    expect(effects).toEqual({ kind: "new", todayDone: false, nextLetter: null, targets: [] });
  });

  test("a session on the last session's date goes after it, so it picks the next letter", () => {
    const effects = effectsOf([monday], logged("2026-01-05", "C", 20, 10), plan, TODAY);
    expect(effects.kind === "new" && effects.nextLetter).toBe("A");
    expect(effects.kind === "new" && effects.todayDone).toBe(false);
  });

  test("a backfilled miss changes the next target as the engine prescribes it", () => {
    // Monday missed (7 reps, under 8). A second miss before it makes two in a row, so the engine steps the weight down.
    const missed = logged("2026-01-05", "A", 24, 7);
    const backfill = logged("2026-01-02", "C", 24, 6);
    const effects = effectsOf([missed], backfill, plan, TODAY);
    if (effects.kind !== "new") throw new Error("expected a new session");
    expect(effects.targets.map(({ before, after }) => [after.exerciseId, before.weight, after.weight, after.targetReps])).toEqual([[squat, 24, 22, 8]]);
    expect(effects.targets.map((t) => t.after)).toEqual(nextSession([missed, backfill], plan, TODAY).exercises.filter((e) => e.exerciseId === squat));
  });

  test("an identical session already stored is a duplicate, with no other effect", () => {
    expect(effectsOf([monday], { ...monday, exercises: [...monday.exercises] }, plan, TODAY)).toEqual({ kind: "duplicate" });
  });

  test("a backfill that ends a deload lists every move of the next session whose target changes", () => {
    // Nine days since the last session make today a deload: one set fewer, at 90 percent. A session three days ago ends it.
    const last = { ...logged("2025-12-29", "B", 24, 10), exercises: [squat, pushUp, row].map((exerciseId) => ({ exerciseId, sets: same(2, 20, 10, 2) })) };
    const backfill = { ...logged("2026-01-04", "B", 20, 10), exercises: [{ exerciseId: pushUp, sets: same(2, 20, 10, 2) }] };
    const effects = effectsOf([last], backfill, plan, TODAY);
    if (effects.kind !== "new") throw new Error("expected a new session");
    expect(effects.nextLetter).toBeNull();
    expect(effects.targets.map((t) => [t.after.exerciseId, t.before.targetSets, t.after.targetSets]).sort()).toEqual(
      [
        [row, 1, 2],
        [squat, 1, 2],
        [pushUp, 1, 2],
      ].sort(),
    );
    expect(effects.targets.map((t) => t.after)).toEqual(expect.arrayContaining(nextSession([last, backfill], plan, TODAY).exercises));
  });

  test("a backfill that ends a bridge lists a move whose only change is its RPE", () => {
    // Twenty days since the last session make today a bridge. A session ten days ago turns it into a deload, which keeps
    // a never-logged three-set move at two sets of its minimum reps, but without the bridge's RPE 5.
    const threeSets: Plan = { ...plan, catalog: plan.catalog.map((e) => (e.id === row ? { ...e, sets: 3 } : e)) };
    const last = logged("2025-12-18", "A", 24, 10);
    const backfill = logged("2025-12-28", "A", 24, 10);
    const effects = effectsOf([last], backfill, threeSets, TODAY);
    if (effects.kind !== "new") throw new Error("expected a new session");
    const change = effects.targets.find((t) => t.after.exerciseId === row);
    expect(change && [change.before.targetSets, change.after.targetSets, change.before.weight, change.after.weight]).toEqual([2, 2, null, null]);
    expect(change && [change.before.targetRpe, change.after.targetRpe]).toEqual([5, undefined]);
  });

  test("a backfill stored after later sessions is read in date order, as the engine reads it", () => {
    // Storage appends, so the backfill comes after Monday. The engine orders by date: no refusal, and Monday stays the last.
    const backfill = logged(FRIDAY_BEFORE, "C", 22, 9);
    const effects = effectsOf([monday], backfill, plan, TODAY);
    expect(effects).toEqual({ kind: "new", todayDone: false, nextLetter: null, targets: [] });
    expect(nextSession([monday, backfill], plan, TODAY)).toEqual(nextSession([backfill, monday], plan, TODAY));
  });
});

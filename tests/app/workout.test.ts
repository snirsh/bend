import { describe, expect, test } from "bun:test";
import { nextSession } from "../../src/engine/index.ts";
import type { LoggedSession, LoggedSet } from "../../src/engine/types.ts";
import { dayMoves, type InProgress, logSet, MAX_LOGGED_RIR, setRoughNight, startWorkout, toLoggedSession, upNext } from "../../src/app/workout.ts";
import { readInProgress, UnreadableWorkout } from "../../src/app/saved-workout.ts";
import savedV1 from "../fixtures/in-progress-v1.json";
import { day, ex, same, session, sets } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";

const start = (history: readonly LoggedSession[], today: number): InProgress => startWorkout(nextSession(history, fixturePlan, day(today)), fixturePlan);

/** Each slot as "<exercise><set number>", e.g. "bench1". */
const slots = (s: InProgress): string[] => s.order.map(({ exerciseId, setIndex }) => `${exerciseId}${setIndex + 1}`);

const logAll = (s: InProgress, ...logged: LoggedSet[]): InProgress => logged.reduce(logSet, s);

const set = (weight: number, reps: number, rir: number): LoggedSet => ({ weight, reps, rir });

describe("set order", () => {
  test("a superset interleaves A1, B1, A2, B2, then straight sets follow", () => {
    const s = start([], 0);
    expect(slots(s)).toEqual(["bench1", "row1", "bench2", "row2", "bench3", "row3", "rdl1", "rdl2", "rdl3"]);
    expect(s.order.map((o) => o.block)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1]);
  });

  test("with unequal set counts the shorter exercise stops and the longer one carries on", () => {
    const s = start([session(day(0), "A")], 1);
    expect(s.prescription.letter).toBe("B");
    expect(slots(s)).toEqual(["squat1", "raise1", "squat2", "raise2", "squat3", "calf1"]);
  });

  test("in a bridge, the swapped-in exercise takes the place of the one it replaces", () => {
    const s = start([session(day(0), "C")], 20);
    expect(s.prescription).toMatchObject({ letter: "A", mode: "bridge" });
    expect(slots(s)).toEqual(["bench1", "row1", "bench2", "row2", "curl1", "curl2"]);
  });

  test("a bridge swap onto an exercise already on the day leaves that exercise as straight sets", () => {
    const s = start([session(day(0), "B")], 20);
    expect(s.prescription).toMatchObject({ letter: "C", mode: "bridge" });
    expect(slots(s)).toEqual(["curl1", "curl2"]);
    expect(s.order.map((o) => o.block)).toEqual([0, 0]);
  });
});

describe("logging", () => {
  test("each logged set advances to the next slot, and nothing is up next once all are logged", () => {
    const s = start([session(day(0), "A")], 1);
    expect(upNext(s, [])?.slot).toEqual({ exerciseId: ids.squat, setIndex: 0, block: 0 });
    const two = logAll(s, set(80, 8, 2));
    expect(upNext(two, [])?.slot).toEqual({ exerciseId: ids.raise, setIndex: 0, block: 0 });
    const done = logAll(two, set(10, 15, 2), set(80, 8, 2), set(10, 15, 2), set(80, 7, 1), set(40, 12, 2));
    expect(upNext(done, [])).toBeNull();
    expect(logSet(done, set(80, 8, 2))).toEqual(done);
  });

  test.each([
    ["zero weight", set(0, 8, 2)],
    ["negative weight", set(-20, 8, 2)],
    ["fractional reps", set(60, 7.5, 2)],
    ["RIR above 10", set(60, 8, 11)],
  ])("a set the engine would reject (%s) is refused", (_label, bad) => {
    expect(() => logSet(start([], 0), bad)).toThrow(RangeError);
  });

  test("the app logs RIR 0 to 5", () => {
    expect(MAX_LOGGED_RIR).toBe(5);
    for (const rir of [0, 1, 2, 3, 4, 5]) expect(logSet(start([], 0), set(60, 8, rir)).logged).toEqual([set(60, 8, rir)]);
  });

  test.each([6, -1, 1.5, Number.NaN])("RIR %p is refused", (rir) => {
    expect(() => logSet(start([], 0), set(60, 8, rir))).toThrow(RangeError);
  });
});

describe("prefill and last values", () => {
  const history: LoggedSession[] = [
    session(day(0), "A", [ex(ids.bench, same(2, 55, 10, 2)), ex(ids.row, same(3, 50, 12, 2))]),
    session(day(2), "B"),
    session(day(4), "C"),
    session(day(6), "A", [ex(ids.bench, sets([60, 10, 2], [60, 9, 2], [60, 8, 1]))]),
    session(day(8), "B"),
    session(day(10), "C"),
  ];

  test("an exercise never logged has no weight and aims for the range bottom", () => {
    const first = upNext(start([], 0), []);
    expect(first).toMatchObject({ weight: null, reps: 8, last: null });
    expect(first?.exercise.name).toBe("Bench");
  });

  test("weight comes from the prescription; reps and last come from the same set last time", () => {
    const s = start(history, 12);
    expect(upNext(s, history)).toMatchObject({ weight: 60, reps: 10, last: { weight: 60, reps: 10, rir: 2 } });
    const benchSet3 = logAll(s, set(60, 10, 2), set(52.5, 8, 2), set(60, 9, 2), set(52.5, 8, 2));
    expect(upNext(benchSet3, history)).toMatchObject({
      slot: { exerciseId: ids.bench, setIndex: 2 },
      weight: 60,
      reps: 8,
      last: { weight: 60, reps: 8, rir: 1 },
    });
  });

  test("the latest session that has the exercise supplies last, whatever the history order", () => {
    const shuffled = [...history].reverse();
    expect(upNext(start(shuffled, 12), shuffled)).toMatchObject({ reps: 10, last: { weight: 60, reps: 10, rir: 2 } });
  });

  test("an exercise skipped in recent sessions takes last from the latest session that has it", () => {
    const s = logAll(start(history, 12), set(60, 10, 2));
    expect(upNext(s, history)).toMatchObject({
      slot: { exerciseId: ids.row, setIndex: 0 },
      weight: 52.5,
      reps: 12,
      last: { weight: 50, reps: 12, rir: 2 },
    });
  });

  test("a set past last time's set count aims for the target reps and shows last time's final set", () => {
    const short: LoggedSession[] = [session(day(0), "A", [ex(ids.bench, sets([60, 9, 2], [60, 8, 1]))]), session(day(2), "B"), session(day(4), "C")];
    const benchSet3 = logAll(start(short, 6), set(60, 9, 2), set(40, 8, 2), set(60, 8, 1), set(40, 8, 2));
    expect(upNext(benchSet3, short)).toMatchObject({
      slot: { exerciseId: ids.bench, setIndex: 2 },
      reps: 9,
      last: { weight: 60, reps: 8, rir: 1 },
    });
  });

  test("weight follows the last set logged this session for that exercise", () => {
    const s = logAll(start(history, 12), set(62.5, 9, 2), set(52.5, 8, 2));
    expect(upNext(s, history)).toMatchObject({ slot: { exerciseId: ids.bench, setIndex: 1 }, weight: 62.5 });
  });
});

describe("finishing", () => {
  test("only exercises with logged sets reach the session, sets in order", () => {
    const s = logAll(start([], 0), set(60, 8, 2), set(50, 10, 2), set(60, 7, 1));
    expect(toLoggedSession(s)).toEqual({
      date: day(0),
      letter: "A",
      exercises: [
        { exerciseId: ids.bench, sets: [set(60, 8, 2), set(60, 7, 1)] },
        { exerciseId: ids.row, sets: [set(50, 10, 2)] },
      ],
      tags: [],
    });
  });

  test("a session with nothing logged is not a session", () => {
    expect(toLoggedSession(start([], 0))).toBeNull();
  });

  test("a bridge session logs the swapped-in exercise under its own id", () => {
    const s = logAll(start([session(day(0), "C")], 20), set(50, 8, 3), set(40, 8, 3), set(50, 8, 3), set(40, 8, 3), set(30, 10, 3));
    expect(toLoggedSession(s)?.exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row, ids.curl]);
  });

  test("the finished session is valid history for the engine and moves the rotation on", () => {
    const logged = toLoggedSession(logAll(start([], 0), set(60, 8, 2), set(50, 10, 2)));
    if (!logged) throw new Error("expected a session");
    const next = nextSession([logged], fixturePlan, day(2));
    expect(next.letter).toBe("B");
    expect(nextSession([logged, session(day(2), "B"), session(day(4), "C")], fixturePlan, day(6)).exercises[0]).toMatchObject({
      exerciseId: ids.bench,
      weight: 60,
    });
  });

  test("a finished session tagged rough night does not move progression on", () => {
    const before = [session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2))]), session(day(2), "B"), session(day(4), "C")];
    // Every bench set at the top of its range with RIR 2 would add an increment.
    const topSets = logAll(start(before, 6), set(60, 10, 2), set(50, 10, 2), set(60, 10, 2), set(50, 10, 2), set(60, 10, 2), set(50, 10, 2));
    const benchAfter = (s: InProgress) => {
      const logged = toLoggedSession(s);
      if (!logged) throw new Error("expected a session");
      const history = [...before, logged, session(day(8), "B"), session(day(10), "C")];
      return nextSession(history, fixturePlan, day(12)).exercises.find((e) => e.exerciseId === ids.bench);
    };
    expect(benchAfter(topSets)).toMatchObject({ weight: 62.5, targetReps: 8 });
    expect(benchAfter(setRoughNight(topSets, true))).toMatchObject({ weight: 60, targetReps: 9 });
  });

  test("the rough-night switch tags the session once and can be turned off", () => {
    const s = logAll(start([], 0), set(60, 8, 2));
    const on = setRoughNight(setRoughNight(s, true), true);
    expect(toLoggedSession(on)?.tags).toEqual(["rough-night"]);
    expect(toLoggedSession(setRoughNight(on, false))?.tags).toEqual([]);
  });
});

describe("the day's list", () => {
  const moves = (s: InProgress) =>
    dayMoves(s).map(({ exercise: { exerciseId, weight, targetReps, targetSets }, sets }) => ({
      exerciseId,
      target: [weight, targetReps, targetSets],
      sets: sets.map(({ set: { weight, reps }, hit }) => `${weight}x${reps} ${hit ? "hit" : "miss"}`),
    }));

  test("lists every move of the day in workout order with the engine's target, before anything is logged", () => {
    const history = [
      session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 2)), ex(ids.row, sets([50, 9, 2], [50, 9, 2], [50, 8, 2]))]),
      session(day(2), "B"),
      session(day(4), "C"),
    ];
    expect(moves(start(history, 6))).toEqual([
      { exerciseId: ids.bench, target: [62.5, 8, 3], sets: [] },
      { exerciseId: ids.row, target: [50, 9, 3], sets: [] },
      { exerciseId: ids.rdl, target: [null, 5, 3], sets: [] },
    ]);
  });

  test("each logged set sits under its own move, judged hit or miss against that move's target", () => {
    const history = [session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 2))]), session(day(2), "B"), session(day(4), "C")];
    const s = logAll(start(history, 6), set(62.5, 8, 2), set(40, 9, 2), set(60, 8, 2), set(40, 7, 2));
    expect(moves(s).map((m) => m.sets)).toEqual([["62.5x8 hit", "60x8 miss"], ["40x9 hit", "40x7 miss"], []]);
  });

  test("a move with no weight yet is judged on reps alone", () => {
    const s = logAll(start([], 0), set(20, 8, 2), set(15, 7, 2));
    expect(moves(s).map((m) => [m.target[0], m.sets])).toEqual([
      [null, ["20x8 hit"]],
      [null, ["15x7 miss"]],
      [null, []],
    ]);
  });

  test("in a bridge the list carries the swapped-in move with its bridge target", () => {
    const s = start([session(day(0), "C", [ex(ids.curl, same(2, 30, 12, 2))])], 20);
    expect(dayMoves(s).map((m) => [m.exercise.exerciseId, m.exercise.targetSets])).toEqual([
      [ids.bench, 2],
      [ids.row, 2],
      [ids.curl, 2],
    ]);
  });
});

test("after a week off the list carries the deload: a set fewer, the bottom of the range, a lighter weight", () => {
  const a = start([session(day(0), "A", [ex(ids.bench, same(3, 60, 9, 2))]), session(day(2), "B"), session(day(4), "C")], 12);
  expect(a.prescription.mode).toBe("deload");
  expect(dayMoves(a)[0]?.exercise).toMatchObject({ exerciseId: ids.bench, targetSets: 2, targetReps: 8, weight: 52.5 });
  expect(dayMoves(logAll(a, set(52.5, 8, 4)))[0]?.sets).toEqual([{ set: set(52.5, 8, 4), hit: true }]);
});

describe("save versions", () => {
  // A workout in progress exactly as the version 1 app saved it: three sets logged, a plan snapshot and the rough-night tag.
  const v1 = (): Record<string, unknown> => structuredClone(savedV1);

  test("a version 1 workout reads as version 2 with every logged set, its plan and its tags", () => {
    const read = readInProgress(v1());
    expect(read).toEqual({ ...v1(), version: 2, dropped: [] } as unknown as InProgress);
    if (!read) throw new Error("expected a workout");
    expect(upNext(read, [])).toMatchObject({ slot: { exerciseId: "push-up", setIndex: 1 }, weight: 10, planned: 2 });
    expect(dayMoves(read).map((m) => m.sets.map((s) => s.hit))).toEqual([[true, false], [true], []]);
    expect(toLoggedSession(read)).toEqual({
      date: "2026-01-07",
      letter: "B",
      exercises: [
        { exerciseId: "goblet-squat", sets: [set(26, 8, 2), set(26, 7, 1)] },
        { exerciseId: "push-up", sets: [set(10, 10, 2)] },
      ],
      tags: ["rough-night"],
    } as unknown as LoggedSession);
  });

  test("a version 1 workout saved before workouts kept their plan, or with nothing logged, still reads", () => {
    const { plan: _plan, ...planless } = v1();
    expect(readInProgress(planless)).toEqual({ ...planless, version: 2, dropped: [] } as unknown as InProgress);
    expect(readInProgress({ ...v1(), logged: [] })?.logged).toEqual([]);
  });

  test("the start time survives logging and resume, while older workouts resume without it", () => {
    const startedAt = Date.parse("2026-01-05T10:00:00Z");
    const workout = startWorkout(nextSession([], fixturePlan, day(0)), fixturePlan, startedAt);
    const saved = logSet(workout, set(60, 8, 2));
    expect(readInProgress(saved)?.startedAt).toBe(startedAt);
    const { startedAt: _, ...old } = saved;
    expect(readInProgress(old)).toEqual(old);
  });

  test.each([NaN, Infinity, Number.MAX_VALUE, 0, -1, "1", null])("resumes without an invalid start time (%s) and keeps the sets", (startedAt) => {
    const { startedAt: _, ...saved } = logSet(start([], 0), set(60, 8, 2));
    expect(readInProgress({ ...saved, startedAt })).toEqual(saved);
  });

  test("a version 2 workout reads back as saved, and no record is no workout", () => {
    const s = logSet(start([], 0), set(60, 8, 2));
    expect(readInProgress(structuredClone(s))).toEqual(s);
    expect(readInProgress(undefined)).toBeNull();
    expect(readInProgress(null)).toBeNull();
  });

  test.each([
    ["a newer save version", { ...v1(), version: 3 }],
    ["no save version", { ...v1(), version: undefined }],
    ["not an object", "workout"],
    ["more sets than slots", { ...v1(), logged: Array.from({ length: 7 }, () => set(20, 8, 2)) }],
    ["a set the engine would refuse", { ...v1(), logged: [set(0, 8, 2)] }],
    ["a slot with no exercise", { ...v1(), order: [{ setIndex: 0, block: 0 }] }],
    ["no prescription", { ...v1(), prescription: null }],
    ["version 2 with no dropped moves", { ...v1(), version: 2 }],
    ["version 2 with a dropped move of no known kind", { ...v1(), version: 2, dropped: [{ kind: "lost", exerciseId: "push-up" }] }],
    ["no date", { ...v1(), prescription: { ...(v1().prescription as object), date: undefined } }],
    ["no session letter", { ...v1(), prescription: { ...(v1().prescription as object), letter: "D" } }],
    ["a move with no target", { ...v1(), prescription: { ...(v1().prescription as object), exercises: [{ exerciseId: "goblet-squat" }] } }],
    ["a slot for a move not prescribed", { ...v1(), order: [{ exerciseId: "lunge", setIndex: 0, block: 0 }], logged: [] }],
    ["an unknown tag", { ...v1(), tags: ["sore"] }],
    ["a damaged plan snapshot", { ...v1(), plan: {} }],
  ])("a record with %s is refused, never read as no workout", (_label, record) => {
    expect(() => readInProgress(record)).toThrow(UnreadableWorkout);
  });
});

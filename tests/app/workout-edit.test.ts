import { describe, expect, test } from "bun:test";
import { nextSession, prescribeDay } from "../../src/engine/index.ts";
import { prescribeExercise } from "../../src/engine/prescribe-exercise.ts";
import type { ExerciseId, LoggedSession, LoggedSet, Plan } from "../../src/engine/types.ts";
import { addSet, editLast, move, putBack, removeAddedSet, reorderable, skip, swap, undoLast } from "../../src/app/workout-edit.ts";
import { dayMoves, type InProgress, logSet, startWorkout, toLoggedSession, upNext } from "../../src/app/workout.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";

const set = (weight: number, reps: number, rir: number): LoggedSet => ({ weight, reps, rir });
const logAll = (s: InProgress, ...logged: LoggedSet[]): InProgress => logged.reduce(logSet, s);
/** Each slot as "<exercise><set number>", e.g. "bench1". */
const slots = (s: InProgress): string[] => s.order.map(({ exerciseId, setIndex }) => `${exerciseId}${setIndex + 1}`);
const sessionOf = (s: InProgress): LoggedSession => {
  const logged = toLoggedSession(s);
  if (!logged) throw new Error("expected a session");
  return logged;
};

/** Day A as three straight blocks: bench, row, RDL. */
const straightPlan: Plan = {
  ...fixturePlan,
  days: {
    ...fixturePlan.days,
    A: {
      letter: "A",
      blocks: [
        { kind: "straight", exercise: ids.bench },
        { kind: "straight", exercise: ids.row },
        { kind: "straight", exercise: ids.rdl },
      ],
    },
  },
};

const start = (plan: Plan = fixturePlan, history: readonly LoggedSession[] = [], today = 0): InProgress => startWorkout(nextSession(history, plan, day(today)), plan);
const swapIn = (s: InProgress, history: readonly LoggedSession[], from: ExerciseId, to: ExerciseId, plan: Plan = fixturePlan) =>
  swap(s, from, prescribeExercise(history, plan, s.prescription.date, to));

describe("undo and edit the last set", () => {
  test("undo takes back the last set and puts its slot up next, keeping the sets before it", () => {
    const s = logAll(start(), set(60, 8, 2), set(50, 10, 2));
    const undone = undoLast(s);
    expect(undone.logged).toEqual([set(60, 8, 2)]);
    expect(upNext(undone, [])?.slot).toEqual({ exerciseId: ids.row, setIndex: 0, block: 0 });
    expect(sessionOf(undone).exercises).toEqual([{ exerciseId: ids.bench, sets: [set(60, 8, 2)] }]);
  });

  test("undo with nothing logged changes nothing, and undoing the only set leaves no session", () => {
    const s = start();
    expect(undoLast(s)).toBe(s);
    expect(toLoggedSession(undoLast(logSet(s, set(60, 8, 2))))).toBeNull();
  });

  test("edit replaces the last set's weight, reps and RIR, and the day list judges the new values", () => {
    const history = [session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 2))]), session(day(2), "B"), session(day(4), "C")];
    const s = logAll(start(fixturePlan, history, 6), set(62.5, 7, 2));
    expect(dayMoves(s)[0]?.sets).toEqual([{ set: set(62.5, 7, 2), hit: false }]);
    const edited = editLast(s, set(62.5, 8, 1));
    expect(edited.logged).toEqual([set(62.5, 8, 1)]);
    expect(dayMoves(edited)[0]?.sets).toEqual([{ set: set(62.5, 8, 1), hit: true }]);
    expect(sessionOf(edited).exercises[0]?.sets).toEqual([set(62.5, 8, 1)]);
  });

  test("edit refuses a set Log set would refuse, and with nothing logged changes nothing", () => {
    const s = logSet(start(), set(60, 8, 2));
    expect(() => editLast(s, set(0, 8, 2))).toThrow(RangeError);
    expect(() => editLast(s, set(60, 8, 6))).toThrow(RangeError);
    const empty = start();
    expect(editLast(empty, set(60, 8, 2))).toBe(empty);
  });
});

describe("skip", () => {
  test("a skipped move records no sets: the session leaves it out and the day list shows it last with none planned", () => {
    const s = skip(start(), ids.rdl);
    expect(slots(s)).toEqual(["bench1", "row1", "bench2", "row2", "bench3", "row3"]);
    expect(dayMoves(s).map((m) => [m.exercise.exerciseId, m.planned, m.sets.length])).toEqual([
      [ids.bench, 3, 0],
      [ids.row, 3, 0],
      [ids.rdl, 0, 0],
    ]);
    const all = logAll(s, ...same(6, 50, 9, 2));
    expect(upNext(all, [])).toBeNull();
    expect(sessionOf(all).exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row]);
  });

  test("skipping one move of a superset leaves the other as its sets", () => {
    expect(slots(skip(start(), ids.row))).toEqual(["bench1", "bench2", "bench3", "rdl1", "rdl2", "rdl3"]);
  });

  test("a move with a set logged cannot be skipped, nor a move not in the workout", () => {
    const s = logSet(start(), set(60, 8, 2));
    expect(skip(s, ids.bench)).toBe(s);
    expect(skip(s, ids.squat)).toBe(s);
  });

  test("the last move left cannot be skipped while nothing is logged, and can once a set is", () => {
    const two = skip(skip(start(), ids.bench), ids.row);
    expect(skip(two, ids.rdl)).toBe(two);
    const logged = logSet(skip(start(), ids.row), set(60, 8, 2));
    const done = skip(logAll(logged, set(60, 8, 2), set(60, 8, 2)), ids.rdl);
    expect(upNext(done, [])).toBeNull();
    expect(sessionOf(done).exercises.map((e) => e.exerciseId)).toEqual([ids.bench]);
  });

  test("a skipped move put back runs last as straight sets", () => {
    const s = putBack(skip(start(), ids.row), ids.row);
    expect(slots(s)).toEqual(["bench1", "bench2", "bench3", "rdl1", "rdl2", "rdl3", "row1", "row2", "row3"]);
    expect(s.order.map((o) => o.block)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    expect(s.dropped).toEqual([]);
    expect(putBack(s, ids.row)).toBe(s);
  });
});

describe("reorder", () => {
  test("only blocks with no set logged reorder", () => {
    const s = start(straightPlan);
    expect(reorderable(s)).toEqual([[ids.bench], [ids.row], [ids.rdl]]);
    expect(reorderable(logSet(s, set(60, 8, 2)))).toEqual([[ids.row], [ids.rdl]]);
    expect(reorderable(start())).toEqual([[ids.bench, ids.row], [ids.rdl]]);
  });

  test("moving a block up runs it earlier; the started block finishes first and logged sets stay put", () => {
    const s = logSet(start(straightPlan), set(60, 8, 2));
    const moved = move(s, ids.rdl, -1);
    expect(slots(moved)).toEqual(["bench1", "bench2", "bench3", "rdl1", "rdl2", "rdl3", "row1", "row2", "row3"]);
    expect(moved.order.map((o) => o.block)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    expect(moved.logged).toEqual(s.logged);
    expect(dayMoves(moved).map((m) => m.exercise.exerciseId)).toEqual([ids.bench, ids.rdl, ids.row]);
  });

  test("a superset moves as one block, and moving the first block down changes what is up next", () => {
    const moved = move(start(), ids.row, 1);
    expect(slots(moved)).toEqual(["rdl1", "rdl2", "rdl3", "bench1", "row1", "bench2", "row2", "bench3", "row3"]);
    expect(upNext(moved, [])?.slot).toEqual({ exerciseId: ids.rdl, setIndex: 0, block: 0 });
  });

  test("a started block, the first block up and the last block down stay put", () => {
    const s = logSet(start(straightPlan), set(60, 8, 2));
    expect(move(s, ids.bench, 1)).toBe(s);
    expect(move(s, ids.row, -1)).toBe(s);
    expect(move(s, ids.rdl, 1)).toBe(s);
  });
});

describe("extra sets", () => {
  test("a set added mid-superset joins the end of the block", () => {
    const s = addSet(logSet(start(), set(60, 8, 2)), ids.bench);
    expect(slots(s)).toEqual(["bench1", "row1", "bench2", "row2", "bench3", "row3", "bench4", "rdl1", "rdl2", "rdl3"]);
    expect(dayMoves(s)[0]?.planned).toBe(4);
  });

  test("a set added to a finished move is up next, numbered past the prescribed sets", () => {
    const s = addSet(logAll(start(straightPlan), ...same(3, 60, 8, 2)), ids.bench);
    expect(upNext(s, [])).toMatchObject({ slot: { exerciseId: ids.bench, setIndex: 3 }, planned: 4, weight: 60 });
  });

  test("an extra set is judged against the same target and saved with the others", () => {
    const history = [session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 2))]), session(day(2), "B"), session(day(4), "C")];
    const base = logAll(start(straightPlan, history, 6), ...same(3, 62.5, 8, 2));
    const s = logAll(addSet(addSet(base, ids.bench), ids.bench), set(62.5, 8, 2), set(62.5, 7, 2));
    expect(dayMoves(s)[0]?.sets.map((x) => x.hit)).toEqual([true, true, true, true, false]);
    expect(sessionOf(s).exercises[0]?.sets).toHaveLength(5);
  });

  test("the last added set still to do can be taken back; a prescribed or logged set cannot", () => {
    const s = addSet(logSet(start(straightPlan), set(60, 8, 2)), ids.bench);
    expect(slots(removeAddedSet(s, ids.bench))).toEqual(slots(start(straightPlan)));
    const fresh = start(straightPlan);
    expect(removeAddedSet(fresh, ids.bench)).toBe(fresh);
    const loggedExtra = logAll(addSet(logAll(fresh, ...same(3, 60, 8, 2)), ids.bench), set(60, 8, 2));
    expect(removeAddedSet(loggedExtra, ids.bench)).toBe(loggedExtra);
  });
});

describe("swap", () => {
  const history = [session(day(0), "B", [ex(ids.squat, same(3, 80, 8, 2))]), session(day(2), "C"), session(day(4), "A")];

  test("the swapped-in move takes the sets in place of the old one, with targets from its own history", () => {
    const s = swapIn(startWorkout(prescribeDay(history, straightPlan, day(6), "A"), straightPlan), history, ids.rdl, ids.squat, straightPlan);
    expect(slots(s)).toEqual(["bench1", "bench2", "bench3", "row1", "row2", "row3", "squat1", "squat2", "squat3"]);
    const squat = dayMoves(s).find((m) => m.exercise.exerciseId === ids.squat);
    expect(squat?.exercise).toMatchObject({ weight: 80, targetReps: 9, targetSets: 3 });
    expect(squat?.replaces?.exerciseId).toBe(ids.rdl);
    expect(dayMoves(s).map((m) => m.exercise.exerciseId)).toEqual([ids.bench, ids.row, ids.squat]);
  });

  test("a move never logged comes in with no weight: the lifter picks one", () => {
    const s = swapIn(start(), [], ids.rdl, ids.calf);
    expect(upNext(logAll(s, ...same(6, 50, 9, 2)), [])).toMatchObject({ exercise: { exerciseId: ids.calf, targetSets: 3 }, weight: null });
  });

  test("the session logs the new move's id and records nothing for the old one", () => {
    const s = logAll(swapIn(skip(start(), ids.row), [], ids.bench, ids.squat), set(80, 8, 2));
    expect(sessionOf(s).exercises).toEqual([{ exerciseId: ids.squat, sets: [set(80, 8, 2)] }]);
  });

  test("swapping back to the day's own move undoes the swap", () => {
    const s = start();
    const back = swapIn(swapIn(s, [], ids.rdl, ids.squat), [], ids.squat, ids.rdl);
    expect(back).toEqual(s);
  });

  test("a move swapped in and swapped again leaves the workout: the new move stands in for the day's own", () => {
    const s = swapIn(swapIn(start(), [], ids.rdl, ids.squat), [], ids.squat, ids.curl);
    expect(s.prescription.exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row, ids.rdl, ids.curl]);
    expect(s.dropped).toEqual([{ kind: "swapped", exerciseId: ids.rdl, to: ids.curl }]);
    expect(dayMoves(s).at(-1)).toMatchObject({ exercise: { exerciseId: ids.curl, targetSets: 3 }, replaces: { exerciseId: ids.rdl } });
    expect(slots(s).slice(-3)).toEqual(["curl1", "curl2", "curl3"]);
  });

  test("a superset partner swapped keeps the interleave", () => {
    expect(slots(swapIn(start(), [], ids.row, ids.raise))).toEqual(["bench1", "raise1", "bench2", "raise2", "bench3", "raise3", "rdl1", "rdl2", "rdl3"]);
  });

  test("a started move, or a move already in the workout, does not swap", () => {
    const s = logSet(start(), set(60, 8, 2));
    expect(swapIn(s, [], ids.bench, ids.squat)).toBe(s);
    expect(swapIn(s, [], ids.rdl, ids.row)).toBe(s);
    const skipped = skip(start(), ids.rdl);
    expect(swapIn(skipped, [], ids.bench, ids.rdl)).toBe(skipped);
  });
});

describe("the engine after a skip or a swap", () => {
  const twoBenchMisses = (second: (s: InProgress) => InProgress) => {
    const first = session(day(0), "A", [ex(ids.bench, same(3, 60, 7, 2))]);
    const before = [first, session(day(2), "B"), session(day(4), "C")];
    const today = sessionOf(second(start(fixturePlan, before, 6)));
    return nextSession([...before, today, session(day(8), "B"), session(day(10), "C")], fixturePlan, day(12)).exercises.find((e) => e.exerciseId === ids.bench);
  };

  test("a skipped lift is no miss: a second real miss steps the weight down, a skip does not", () => {
    expect(twoBenchMisses((s) => logAll(s, set(60, 7, 2), set(50, 9, 2)))).toMatchObject({ weight: 57.5, targetReps: 8 });
    expect(twoBenchMisses((s) => logAll(skip(s, ids.bench), set(50, 9, 2)))).toMatchObject({ weight: 60, targetReps: 8 });
  });

  test("the swapped-in move's sets are its own history, and the old move's progression is untouched", () => {
    const before = [session(day(0), "A", [ex(ids.rdl, same(3, 100, 8, 2))]), session(day(2), "B", [ex(ids.squat, same(3, 80, 10, 2))]), session(day(4), "C")];
    const s = logAll(swapIn(skip(skip(start(fixturePlan, before, 6), ids.bench), ids.row), before, ids.rdl, ids.squat), ...same(3, 82.5, 10, 2));
    const history = [...before, sessionOf(s)];
    expect(sessionOf(s).exercises.map((e) => e.exerciseId)).toEqual([ids.squat]);
    expect(prescribeExercise(history, fixturePlan, day(8), ids.squat)).toMatchObject({ weight: 85, targetReps: 5 });
    expect(prescribeExercise(history, fixturePlan, day(8), ids.rdl)).toMatchObject({ weight: 100, targetReps: 9 });
  });

  test("prescribeExercise gives a move what its day would prescribe it", () => {
    const history = [session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 2))]), session(day(2), "B"), session(day(4), "C")];
    for (const e of prescribeDay(history, fixturePlan, day(6), "A").exercises) {
      expect(prescribeExercise(history, fixturePlan, day(6), e.exerciseId)).toEqual(e);
    }
  });
});

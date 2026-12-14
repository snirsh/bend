import { describe, expect, test } from "bun:test";
import { nextSession, prescribeDay } from "../src/engine/index.ts";
import type { ExerciseId, LoggedSession, Mode, SessionLetter } from "../src/engine/types.ts";
import { day, ex, rough, same, session } from "./fixtures/history.ts";
import { fixturePlan, ids } from "./fixtures/plan.ts";
import { pick } from "./helpers.ts";

// A and B log none of C's exercises (RDL, curl), so C has only the seed to start from.
const a = (n: number) => session(day(n), "A", [ex(ids.bench, same(3, 60, 10, 1)), ex(ids.row, same(3, 50, 9, 2))]);
const b = (n: number) => session(day(n), "B", [ex(ids.squat, same(3, 70, 10, 2)), ex(ids.raise, same(2, 12, 15, 2)), ex(ids.calf, same(1, 40, 12, 2))]);
const seed: ReadonlyMap<ExerciseId, number> = new Map([
  [ids.rdl, 100],
  [ids.curl, 35],
]);

describe("a seed of starting weights", () => {
  test("gives C its seeded weights after A then B, where without it C has none", () => {
    const history = [a(0), b(7)];
    const seeded = nextSession(history, fixturePlan, day(8), seed);
    expect(seeded).toMatchObject({ letter: "C", mode: "normal" });
    expect(pick(seeded, ids.rdl)).toMatchObject({ weight: 100, targetReps: 5, targetSets: 3 });
    expect(pick(seeded, ids.curl)).toMatchObject({ weight: 35, targetReps: 10, targetSets: 3 });

    const unseeded = nextSession(history, fixturePlan, day(8));
    expect(unseeded.letter).toBe("C");
    expect(unseeded.exercises.map((e) => e.weight)).toEqual([null, null]);
  });

  test("is scaled by a deload like any other starting weight", () => {
    // Eight days after B is a deload: 90% of the seed, rounded down to the increment (2.5 kg for both).
    const deload = nextSession([a(0), b(7)], fixturePlan, day(15), seed);
    expect(deload).toMatchObject({ letter: "C", mode: "deload" });
    expect(pick(deload, ids.rdl)).toMatchObject({ weight: 90, targetSets: 2 });
    expect(pick(deload, ids.curl)).toMatchObject({ weight: 30, targetSets: 2 });
  });

  test("loses to a counted app log of the exercise", () => {
    const withRdl = session(day(0), "A", [ex(ids.bench, same(3, 60, 10, 1)), ex(ids.row, same(3, 50, 9, 2)), ex(ids.rdl, same(3, 80, 8, 2))]);
    const next = nextSession([withRdl, b(7)], fixturePlan, day(8), seed);
    expect(next.letter).toBe("C");
    expect(pick(next, ids.rdl)).toMatchObject({ weight: 80, targetReps: 9 });
    expect(pick(next, ids.curl).weight).toBe(35);
  });

  test("loses to an uncounted app log of the exercise", () => {
    const history = [a(0), rough(day(2), "B", [ex(ids.squat, same(3, 75, 4, 0))])];
    const dayB = prescribeDay(history, fixturePlan, day(3), "B", new Map([[ids.squat, 100]]));
    expect(pick(dayB, ids.squat).weight).toBe(75);
  });

  const everyExercise: ReadonlyMap<ExerciseId, number> = new Map(fixturePlan.catalog.map((e) => [e.id, 50]));
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: number; letter: SessionLetter; mode: Mode }> = [
    { name: "no history", history: [], today: 0, letter: "A", mode: "normal" },
    { name: "after A", history: [a(0)], today: 2, letter: "B", mode: "normal" },
    { name: "after A then B", history: [a(0), b(7)], today: 8, letter: "C", mode: "normal" },
    { name: "a deload after B", history: [a(0), b(7)], today: 15, letter: "C", mode: "deload" },
    { name: "a bridge after B", history: [a(0), b(2)], today: 16, letter: "C", mode: "bridge" },
  ];
  for (const { name, history, today, letter, mode } of cases) {
    test(`never changes the letter or the mode: ${name}`, () => {
      const seeded = nextSession(history, fixturePlan, day(today), everyExercise);
      const unseeded = nextSession(history, fixturePlan, day(today));
      expect({ letter: seeded.letter, mode: seeded.mode }).toEqual({ letter, mode });
      expect({ letter: unseeded.letter, mode: unseeded.mode }).toEqual({ letter, mode });
    });
  }
});

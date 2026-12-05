import { describe, expect, test } from "bun:test";
import { nextSession, prescribeDay } from "../src/engine/index.ts";
import type { LoggedSession } from "../src/engine/types.ts";
import { fixturePlan, ids } from "./fixtures/plan.ts";
import { day, ex, rough, same, session, sets } from "./fixtures/history.ts";
import { pick } from "./helpers.ts";

const a = (n: number) => session(day(n), "A", [ex(ids.bench, same(3, 60, 10, 1)), ex(ids.row, same(3, 50, 9, 2)), ex(ids.rdl, sets([80, 8, 2], [80, 7, 2], [80, 6, 3]))]);
const b = (n: number) => session(day(n), "B", [ex(ids.squat, same(3, 70, 10, 2)), ex(ids.raise, same(2, 12, 15, 2)), ex(ids.calf, same(1, 40, 12, 2))]);
const c = (n: number) => session(day(n), "C", [ex(ids.rdl, same(3, 82.5, 10, 2)), ex(ids.curl, same(3, 30, 11, 2))]);

describe("prescribeDay", () => {
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: number }> = [
    { name: "no history", history: [], today: 0 },
    { name: "normal, two days after A", history: [a(0)], today: 2 },
    { name: "normal, after a full rotation", history: [a(0), b(2), c(4)], today: 6 },
    { name: "deload after 7 days", history: [a(0), b(2)], today: 9 },
    { name: "bridge after 14 days, with the RDL swap", history: [a(0), b(2)], today: 16 },
    { name: "after a rough night", history: [a(0), rough(day(2), "B", [ex(ids.squat, same(3, 75, 4, 0))])], today: 3 },
    { name: "same-date sessions in input order", history: [b(2), a(2)], today: 3 },
  ];

  for (const { name, history, today } of cases) {
    test(`for the next letter it is nextSession: ${name}`, () => {
      const next = nextSession(history, fixturePlan, day(today));
      expect(prescribeDay(history, fixturePlan, day(today), next.letter)).toEqual(next);
    });
  }

  test("another letter gets its own day's exercises, the same mode, and each exercise's own weight", () => {
    const history = [a(0), b(2)];
    const next = nextSession(history, fixturePlan, day(4));
    expect(next.letter).toBe("C");
    const dayA = prescribeDay(history, fixturePlan, day(4), "A");
    expect(dayA.letter).toBe("A");
    expect(dayA.mode).toBe(next.mode);
    expect(dayA.exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row, ids.rdl]);
    // The RDL is on A and on C: the same history gives it the same dose on either day.
    expect(pick(dayA, ids.rdl)).toEqual(pick(next, ids.rdl));
    expect(pick(dayA, ids.rdl).weight).toBe(80);
    expect(pick(dayA, ids.bench)).toMatchObject({ targetSets: 3, weight: 62.5, targetReps: 8 });
  });

  test("another letter in a bridge gets the bridge sets and swaps", () => {
    const dayA = prescribeDay([a(0), b(2)], fixturePlan, day(16), "A");
    expect(dayA.mode).toBe("bridge");
    expect(dayA.exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row, ids.curl]);
    expect(pick(dayA, ids.curl)).toMatchObject({ substitutedFrom: ids.rdl, targetSets: 2, weight: null });
  });

  test("refuses a history the engine rejects, whatever the letter", () => {
    expect(() => prescribeDay([a(5)], fixturePlan, day(4), "B")).toThrow(RangeError);
    expect(() => prescribeDay([session(day(0), "A", [ex(ids.bench, [])])], fixturePlan, day(2), "C")).toThrow(RangeError);
  });
});

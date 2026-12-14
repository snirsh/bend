import { describe, expect, test } from "bun:test";
import { parseSpreadsheet, sheetSeed, type SheetSession } from "../../src/app/spreadsheet.ts";
import { nextSession } from "../../src/engine/index.ts";
import type { ExerciseId } from "../../src/engine/types.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { pick } from "../helpers.ts";

/** A spreadsheet session; each exercise is [exercise id or null, set weights in kg]. */
const sheet = (seq: number, date: number, ...exercises: [ExerciseId | null, number[]][]): SheetSession => ({
  seq,
  date: day(date),
  letter: null,
  exercises: exercises.map(([exerciseId, weights]) => ({ exerciseId, name: exerciseId ?? "Unmapped", sets: weights.map((weight) => ({ weight, reps: 8 })) })),
});

const seedOf = (sessions: readonly SheetSession[]) => sheetSeed({ sessions, truncated: false }, fixturePlan);

describe("sheetSeed", () => {
  test("takes each exercise's heaviest set from the latest-dated session that has it", () => {
    const sessions = [
      sheet(1, 1, [ids.rdl, [80, 85]]),
      sheet(2, 3, [ids.rdl, [90, 87.5]], [ids.curl, [30, 27.5]]),
      sheet(3, 2, [ids.rdl, [100]], [ids.curl, [40]], [ids.calf, [12, 14]]),
    ];
    expect(seedOf(sessions)).toEqual(
      new Map([
        [ids.rdl, 90],
        [ids.curl, 30],
        [ids.calf, 14],
      ]),
    );
  });

  test("on a date tie the higher seq wins, whatever the input order", () => {
    expect(seedOf([sheet(5, 4, [ids.bench, [60]]), sheet(4, 4, [ids.bench, [70]])])).toEqual(new Map([[ids.bench, 60]]));
    expect(seedOf([sheet(4, 4, [ids.bench, [70]]), sheet(5, 4, [ids.bench, [60]])])).toEqual(new Map([[ids.bench, 60]]));
  });

  test("takes the heaviest set across every row of the exercise in that session", () => {
    expect(seedOf([sheet(1, 1, [ids.squat, [60, 65]], [ids.squat, [70, 67.5]])])).toEqual(new Map([[ids.squat, 70]]));
  });

  test("skips rows with no exercise id", () => {
    expect(seedOf([sheet(1, 1, [null, [200]], [ids.calf, [40]]), sheet(2, 2, [null, [300]])])).toEqual(new Map([[ids.calf, 40]]));
    expect(seedOf([])).toEqual(new Map());
  });

  test("seeds C's weights after an app A then B whose exercises the sheet last logged", () => {
    const history = [session(day(10), "A", [ex(ids.bench, same(3, 60, 10, 1))]), session(day(17), "B", [ex(ids.squat, same(3, 70, 10, 2))])];
    const seed = seedOf([sheet(1, 1, [ids.rdl, [80, 85]], [ids.curl, [30]]), sheet(2, 2, [ids.bench, [100]])]);
    const next = nextSession(history, fixturePlan, day(18), seed);
    expect(next).toMatchObject({ letter: "C", mode: "normal" });
    expect(pick(next, ids.rdl).weight).toBe(85);
    expect(pick(next, ids.curl).weight).toBe(30);
  });
});

describe("sheetSeed and dumbbell weights", () => {
  // Raise is the fixture plan's dumbbell move.
  const raise = (seq: number, date: number, sets: { weight: number; basis?: "combined" }[]): SheetSession => ({
    seq,
    date: day(date),
    letter: null,
    exercises: [{ exerciseId: ids.raise, name: "Raise", sets: sets.map((s) => ({ ...s, reps: 15 })) }],
  });

  test("a dumbbell set counts only when marked as both hands together", () => {
    expect(seedOf([raise(1, 1, [{ weight: 20, basis: "combined" }, { weight: 24 }])])).toEqual(new Map([[ids.raise, 20]]));
  });

  test("a later dumbbell session with no combined set falls back to an earlier one, or to no seed", () => {
    expect(seedOf([raise(1, 1, [{ weight: 20, basis: "combined" }]), raise(2, 2, [{ weight: 12 }])])).toEqual(new Map([[ids.raise, 20]]));
    expect(seedOf([raise(2, 2, [{ weight: 12 }])])).toEqual(new Map());
  });

  test("an answer that stopped short seeds nothing, since it holds the oldest sessions", () => {
    expect(sheetSeed({ sessions: [sheet(1, 1, [ids.rdl, [80]])], truncated: true }, fixturePlan)).toEqual(new Map());
  });
});

describe("parseSpreadsheet and bases", () => {
  const body = (exercise: Record<string, unknown>) => ({ sessions: [{ seq: 1, date: "2026-11-04", letter: "C", exercises: [exercise] }], truncated: false });

  test("a set marked combined in `bases` keeps that basis; one per hand or unmarked has none", () => {
    const read = parseSpreadsheet(
      body({
        exerciseId: "raise",
        name: "Raise",
        sets: [
          ["20", 15],
          ["10", 15],
          ["12", 15],
        ],
        bases: ["combined", "per_hand", null],
      }),
    );
    expect(read?.sessions[0]?.exercises[0]?.sets).toEqual([
      { weight: 20, reps: 15, basis: "combined" },
      { weight: 10, reps: 15 },
      { weight: 12, reps: 15 },
    ]);
  });

  test("an answer with no `bases`, as the server sent before, or one that does not line up, reads with no basis", () => {
    for (const bases of [undefined, ["combined"]]) {
      const read = parseSpreadsheet(
        body({
          exerciseId: "raise",
          name: "Raise",
          sets: [
            ["20", 15],
            ["10", 15],
          ],
          ...(bases ? { bases } : {}),
        }),
      );
      expect(read as unknown).toEqual({
        sessions: [
          {
            seq: 1,
            date: "2026-11-04",
            letter: "C",
            exercises: [
              {
                exerciseId: "raise",
                name: "Raise",
                sets: [
                  { weight: 20, reps: 15 },
                  { weight: 10, reps: 15 },
                ],
              },
            ],
          },
        ],
        truncated: false,
      });
    }
  });
});

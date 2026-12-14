import { describe, expect, test } from "bun:test";
import { sheetSeed, type SheetSession } from "../../src/app/spreadsheet.ts";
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

describe("sheetSeed", () => {
  test("takes each exercise's heaviest set from the latest-dated session that has it", () => {
    const sessions = [
      sheet(1, 1, [ids.rdl, [80, 85]]),
      sheet(2, 3, [ids.rdl, [90, 87.5]], [ids.curl, [30, 27.5]]),
      sheet(3, 2, [ids.rdl, [100]], [ids.curl, [40]], [ids.raise, [12, 14]]),
    ];
    expect(sheetSeed(sessions)).toEqual(
      new Map([
        [ids.rdl, 90],
        [ids.curl, 30],
        [ids.raise, 14],
      ]),
    );
  });

  test("on a date tie the higher seq wins, whatever the input order", () => {
    expect(sheetSeed([sheet(5, 4, [ids.bench, [60]]), sheet(4, 4, [ids.bench, [70]])])).toEqual(new Map([[ids.bench, 60]]));
    expect(sheetSeed([sheet(4, 4, [ids.bench, [70]]), sheet(5, 4, [ids.bench, [60]])])).toEqual(new Map([[ids.bench, 60]]));
  });

  test("takes the heaviest set across every row of the exercise in that session", () => {
    expect(sheetSeed([sheet(1, 1, [ids.squat, [60, 65]], [ids.squat, [70, 67.5]])])).toEqual(new Map([[ids.squat, 70]]));
  });

  test("skips rows with no exercise id", () => {
    expect(sheetSeed([sheet(1, 1, [null, [200]], [ids.calf, [40]]), sheet(2, 2, [null, [300]])])).toEqual(new Map([[ids.calf, 40]]));
    expect(sheetSeed([])).toEqual(new Map());
  });

  test("seeds C's weights after an app A then B whose exercises the sheet last logged", () => {
    const history = [session(day(10), "A", [ex(ids.bench, same(3, 60, 10, 1))]), session(day(17), "B", [ex(ids.squat, same(3, 70, 10, 2))])];
    const seed = sheetSeed([sheet(1, 1, [ids.rdl, [80, 85]], [ids.curl, [30]]), sheet(2, 2, [ids.bench, [100]])]);
    const next = nextSession(history, fixturePlan, day(18), seed);
    expect(next).toMatchObject({ letter: "C", mode: "normal" });
    expect(pick(next, ids.rdl).weight).toBe(85);
    expect(pick(next, ids.curl).weight).toBe(30);
  });
});

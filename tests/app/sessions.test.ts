import { describe, expect, test } from "bun:test";
import { sessionKey } from "../../src/app/backup.ts";
import { findSession, sessionRows } from "../../src/app/sessions.ts";
import { ids } from "../fixtures/plan.ts";
import { day, ex, rough, same, session, sets } from "../fixtures/history.ts";

const squatDay = session(day(3), "B", [ex(ids.squat, same(3, 70, 8, 2)), ex(ids.raise, same(2, 12, 15, 1)), ex(ids.calf, same(1, 40, 12, 3))]);
const benchDay = session(day(0), "A", [ex(ids.bench, sets([60, 9, 2], [60, 8, 1], [57.5, 10, 3])), ex(ids.row, same(3, 50, 10, 2))]);
const sameDayFirst = session(day(5), "C", [ex(ids.rdl, same(2, 80, 8, 2))]);
const sameDaySecond = rough(day(5), "A", [ex(ids.bench, sets([60, 6, 0]))]);

describe("sessionRows", () => {
  test("newest first, whatever order the history is stored in", () => {
    expect(sessionRows([squatDay, benchDay]).map((r) => [r.date, r.letter])).toEqual([
      [day(3), "B"],
      [day(0), "A"],
    ]);
  });

  test("of two sessions on one date, the one stored later is newer and comes first", () => {
    expect(sessionRows([benchDay, sameDayFirst, squatDay, sameDaySecond]).map((r) => [r.date, r.letter])).toEqual([
      [day(5), "A"],
      [day(5), "C"],
      [day(3), "B"],
      [day(0), "A"],
    ]);
  });

  test("counts every set across the session's exercises", () => {
    expect(sessionRows([benchDay, squatDay, sameDaySecond]).map((r) => r.sets)).toEqual([1, 6, 6]);
  });

  test("each row carries its session and that session's key", () => {
    const [row] = sessionRows([benchDay]);
    expect(row?.session).toBe(benchDay);
    expect(row?.key).toBe(sessionKey(benchDay));
  });

  test("no history, no rows", () => {
    expect(sessionRows([])).toEqual([]);
  });
});

describe("findSession", () => {
  const history = [benchDay, squatDay, sameDayFirst, sameDaySecond];

  test("finds a row's session by its key, with every exercise and every set's weight, reps and RIR", () => {
    const found = findSession(history, sessionRows(history)[3]!.key);
    expect(found?.exercises.map((e) => [e.exerciseId, e.sets.map((s) => [s.weight, s.reps, s.rir])])).toEqual([
      [
        ids.bench,
        [
          [60, 9, 2],
          [60, 8, 1],
          [57.5, 10, 3],
        ],
      ],
      [
        ids.row,
        [
          [50, 10, 2],
          [50, 10, 2],
          [50, 10, 2],
        ],
      ],
    ]);
    expect(findSession(history, sessionKey(sameDaySecond))?.tags).toEqual(["rough-night"]);
  });

  test("an unknown key finds nothing", () => {
    expect(findSession(history, "not a stored session")).toBeNull();
    expect(findSession([], sessionKey(benchDay))).toBeNull();
  });
});

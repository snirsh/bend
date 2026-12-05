import { describe, expect, test } from "bun:test";
import type { Plan, SessionLetter } from "../../src/engine/types.ts";
import { todaysStart } from "../../src/app/preview.ts";
import { DEFAULT_WEEK } from "../../src/plan/week.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { day, ex, same, session } from "../fixtures/history.ts";

// day(0) is Thursday 2026-01-01: a training day under DEFAULT_WEEK (Sunday to Thursday). day(1) is Friday, a rest day.
const THURSDAY = 0;
const FRIDAY = 1;
const SUNDAY = 3;

const a = (n: number) => session(day(n), "A", [ex(ids.bench, same(3, 60, 9, 2)), ex(ids.row, same(3, 50, 9, 2)), ex(ids.rdl, same(3, 80, 8, 2))]);

const withEmptyDay = (letter: SessionLetter): Plan => ({ ...fixturePlan, days: { ...fixturePlan.days, [letter]: { letter, blocks: [] } } });

describe("todaysStart", () => {
  test("a training day with nothing logged starts the next letter as the primary action", () => {
    expect(todaysStart([], fixturePlan, DEFAULT_WEEK, day(THURSDAY))).toEqual({ kind: "start", letter: "A", anyway: false });
    expect(todaysStart([a(THURSDAY)], fixturePlan, DEFAULT_WEEK, day(SUNDAY))).toEqual({ kind: "start", letter: "B", anyway: false });
  });

  test("a rest day starts anyway", () => {
    expect(todaysStart([a(THURSDAY)], fixturePlan, DEFAULT_WEEK, day(FRIDAY))).toEqual({ kind: "start", letter: "B", anyway: true });
  });

  test("a training day with a session already logged starts anyway", () => {
    expect(todaysStart([a(SUNDAY)], fixturePlan, DEFAULT_WEEK, day(SUNDAY))).toEqual({ kind: "start", letter: "B", anyway: true });
  });

  test("a next session whose plan day has no exercises does not start", () => {
    expect(todaysStart([a(THURSDAY)], withEmptyDay("B"), DEFAULT_WEEK, day(SUNDAY))).toEqual({ kind: "empty", letter: "B" });
  });

  test("a history the engine refuses gives its message", () => {
    const rule = todaysStart([a(SUNDAY)], fixturePlan, DEFAULT_WEEK, day(FRIDAY));
    expect(rule.kind).toBe("refused");
    expect(rule.kind === "refused" && rule.message).toContain("before the last session");
  });
});

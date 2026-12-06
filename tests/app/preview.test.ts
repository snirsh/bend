import { describe, expect, test } from "bun:test";
import { nextSession, prescribeDay } from "../../src/engine/prescribe.ts";
import type { LoggedSession, Plan, SessionLetter } from "../../src/engine/types.ts";
import type { MovementCue } from "../../src/app/cues.ts";
import { nextPreview, nextTargets, previewDay, todaysStart, type DayPreview } from "../../src/app/preview.ts";
import type { TrainerNote } from "../../src/app/trainer-notes.ts";
import { DEFAULT_WEEK } from "../../src/plan/week.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { pick } from "../helpers.ts";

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

const benchCue: MovementCue = { setup: "Synthetic setup.", points: ["Synthetic point one.", "Synthetic point two."], mistake: "Synthetic mistake." };
const CUES: ReadonlyMap<string, MovementCue> = new Map([[ids.bench, benchCue]]);

const note = (id: string, letter: SessionLetter | null, createdAt: string, over: Partial<TrainerNote> = {}): TrainerNote => ({
  id,
  kind: "pre",
  letter,
  weekStart: null,
  body: `Synthetic note ${id}.`,
  createdAt,
  ...over,
});

const ready = (preview: DayPreview) => {
  if (preview.kind !== "ready") throw new Error(`expected a ready preview, got ${preview.kind}`);
  return preview;
};

const preview = (history: readonly LoggedSession[], today: number, letter: SessionLetter, notes: readonly TrainerNote[] = [], plan: Plan = fixturePlan) =>
  previewDay(history, plan, DEFAULT_WEEK, day(today), letter, notes, CUES);

describe("previewDay", () => {
  test("lists the letter's exercises in plan order with the catalog's sets and rep range", () => {
    const dayA = ready(preview([], THURSDAY, "A"));
    expect(dayA.letter).toBe("A");
    expect(dayA.mode).toBe("normal");
    expect(dayA.exercises.map((e) => [e.name, e.sets, e.repRange.min, e.repRange.max])).toEqual([
      ["Bench", 3, 8, 10],
      ["Row", 3, 8, 12],
      ["RDL", 3, 5, 10],
    ]);
    expect(ready(preview([], THURSDAY, "B")).exercises.map((e) => [e.exerciseId, e.sets])).toEqual([
      [ids.squat, 3],
      [ids.raise, 2],
      [ids.calf, 1],
    ]);
  });

  test("each weight is the one the workout gets: the next letter's from nextSession, and another letter's for the same exercise", () => {
    const history = [a(THURSDAY), session(day(SUNDAY), "B", [ex(ids.squat, same(3, 70, 8, 2))])];
    const next = nextSession(history, fixturePlan, day(SUNDAY + 1));
    expect(next.letter).toBe("C");
    for (const e of ready(preview(history, SUNDAY + 1, "C")).exercises) expect(e.weight).toBe(pick(next, e.exerciseId).weight);
    const dayA = ready(preview(history, SUNDAY + 1, "A"));
    expect(dayA.exercises.map((e) => e.weight)).toEqual([60, 50, 80]);
    expect(dayA.exercises.find((e) => e.exerciseId === ids.rdl)?.weight).toBe(pick(next, ids.rdl).weight);
  });

  test("an exercise never logged has no weight", () => {
    expect(ready(preview([a(THURSDAY)], SUNDAY, "C")).exercises.map((e) => [e.exerciseId, e.weight])).toEqual([
      [ids.rdl, 80],
      [ids.curl, null],
    ]);
  });

  test("a deload shows the deload sets and weights, a bridge its RPE and swaps", () => {
    const deload = ready(preview([a(THURSDAY)], THURSDAY + 8, "A"));
    expect(deload.mode).toBe("deload");
    expect(deload.exercises.map((e) => [e.sets, e.weight])).toEqual([
      [2, 52.5],
      [2, 45],
      [2, 70],
    ]);
    const bridge = ready(preview([a(THURSDAY)], THURSDAY + 17, "A"));
    expect(bridge.mode).toBe("bridge");
    expect(bridge.exercises.map((e) => [e.exerciseId, e.sets, e.targetRpe])).toEqual([
      [ids.bench, 2, 5],
      [ids.row, 2, 5],
      [ids.curl, 2, undefined],
    ]);
  });

  test("an exercise's cue comes from the cue map, and an exercise without one has none", () => {
    const [bench, row] = ready(preview([], THURSDAY, "A")).exercises;
    expect(bench?.cue).toBe(benchCue);
    expect(row?.cue).toBeNull();
  });

  test("shows the notes for its own letter and this week, newest first, not another letter's", () => {
    const notes = [
      note("a-old", "A", "2025-12-30T12:00:00.000Z"),
      note("b", "B", "2025-12-31T12:00:00.000Z"),
      note("week", null, "2025-12-29T12:00:00.000Z", { kind: "week", weekStart: day(-4) }),
    ];
    expect(ready(preview([], THURSDAY, "A", notes)).notes.map((n) => n.id)).toEqual(["a-old", "week"]);
    expect(ready(preview([], THURSDAY, "B", notes)).notes.map((n) => n.id)).toEqual(["b", "week"]);
    expect(ready(preview([], THURSDAY, "C", notes)).notes.map((n) => n.id)).toEqual(["week"]);
  });

  test("only today's next letter can start, as the primary action on a training day", () => {
    const history = [a(THURSDAY)];
    expect(ready(preview(history, SUNDAY, "B")).start).toEqual({ anyway: false });
    expect(ready(preview(history, SUNDAY, "A")).start).toBeNull();
    expect(ready(preview(history, SUNDAY, "C")).start).toBeNull();
  });

  test("the next letter starts anyway on a rest day and on a day with a session logged", () => {
    expect(ready(preview([a(THURSDAY)], FRIDAY, "B")).start).toEqual({ anyway: true });
    expect(ready(preview([a(SUNDAY)], SUNDAY, "B")).start).toEqual({ anyway: true });
  });

  test("a plan day with no exercises yet has none and does not start, even when it is next", () => {
    const empty = ready(preview([a(THURSDAY)], SUNDAY, "B", [], withEmptyDay("B")));
    expect(empty.exercises).toEqual([]);
    expect(empty.start).toBeNull();
    expect(ready(preview([a(THURSDAY)], SUNDAY, "C", [], withEmptyDay("B"))).start).toBeNull();
  });

  test("a history the engine refuses shows the engine's message for every letter", () => {
    for (const letter of ["A", "B", "C"] as const) {
      const refused = preview([a(SUNDAY)], FRIDAY, letter);
      expect(refused.kind).toBe("refused");
      expect(refused.letter).toBe(letter);
      expect(refused.kind === "refused" && refused.message).toContain("before the last session");
    }
  });
});

describe("nextPreview", () => {
  // The week of Sunday 2026-01-04 to Saturday 2026-01-10. DEFAULT_WEEK trains Sunday to Thursday, 3 tiles, minimum 2.
  const [MONDAY, TUESDAY, WEDNESDAY, FRIDAY_9] = [SUNDAY + 1, SUNDAY + 2, SUNDAY + 3, SUNDAY + 5];
  const on = (n: number, letter: SessionLetter) => session(day(n), letter);
  const next = (history: readonly LoggedSession[], today: number, plan: Plan = fixturePlan) => nextPreview(history, plan, DEFAULT_WEEK, day(today));

  test("on a Sunday with nothing logged it is session A, in the first tile", () => {
    expect(next([], SUNDAY)).toEqual({ letter: "A", slot: 0 });
  });

  test("with A done on Monday it is B on Wednesday, in the tile after A's", () => {
    expect(next([on(MONDAY, "A")], WEDNESDAY)).toEqual({ letter: "B", slot: 1 });
  });

  test("on a rest day it is still the next session, in its missed tile", () => {
    expect(next([on(MONDAY, "A")], FRIDAY_9)).toEqual({ letter: "B", slot: 1 });
  });

  test("with every tile done it is the next session, with no tile", () => {
    expect(next([on(SUNDAY, "A"), on(MONDAY, "B"), on(TUESDAY, "C")], WEDNESDAY)).toEqual({ letter: "A" });
  });

  test("a plan day with no exercises yet is still the one it opens", () => {
    expect(next([on(MONDAY, "A")], WEDNESDAY, withEmptyDay("B"))).toEqual({ letter: "B", slot: 1 });
  });

  test("when the engine refuses the history it is the first tile still to do, as the week counts it", () => {
    // A session on Friday with the clock on Wednesday: the engine refuses, and the week ignores the later session.
    expect(next([on(MONDAY, "A"), on(FRIDAY_9, "B")], WEDNESDAY)).toEqual({ letter: "B", slot: 1 });
  });

  test("when the engine refuses the history and every tile is done there is nothing to open", () => {
    expect(next([on(SUNDAY, "A"), on(MONDAY, "B"), on(TUESDAY, "C"), on(FRIDAY_9, "A")], WEDNESDAY)).toBeNull();
  });
});

describe("nextTargets", () => {
  // Session A just finished on day 6: bench at the top of its range, row inside it, RDL short of its bottom.
  const before = [a(0), session(day(2), "B"), session(day(4), "C")];
  const finished = session(day(6), "A", [
    ex(ids.bench, same(3, 60, 10, 2)),
    ex(ids.row, [...same(2, 50, 10, 2), { weight: 50, reps: 9, rir: 2 }]),
    ex(ids.rdl, same(1, 80, 4, 1)),
  ]);
  const history = [...before, finished];
  const targets = (h: readonly LoggedSession[], s = finished) =>
    nextTargets(h, fixturePlan, s, day(6)).map(({ exerciseId, weight, targetReps, targetSets }) => [exerciseId, weight, targetReps, targetSets]);

  test("gives each finished move its next target from history that holds the finished session", () => {
    expect(targets(history)).toEqual([
      [ids.bench, 62.5, 8, 3],
      [ids.row, 50, 10, 3],
      [ids.rdl, 80, 5, 3],
    ]);
  });

  test("is the engine's own prescription for that day, limited to the moves the session logged", () => {
    const onlyBench = session(day(6), "A", [ex(ids.bench, same(3, 60, 10, 2))]);
    const withBench = [...before, onlyBench];
    expect(nextTargets(withBench, fixturePlan, onlyBench, day(6))).toEqual(
      prescribeDay(withBench, fixturePlan, day(6), "A").exercises.filter((e) => e.exerciseId === ids.bench),
    );
  });

  test("is empty when the engine refuses the history: a session dated after today", () => {
    expect(targets([...history, session(day(9), "B")])).toEqual([]);
  });
});

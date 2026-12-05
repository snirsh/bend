import { describe, expect, test } from "bun:test";
import { calendarDate, nextSession } from "../src/engine/index.ts";
import type { LoggedSession, SessionLetter } from "../src/engine/types.ts";
import { DEFAULT_WEEK, weekEnd, weekNudge, weekSlots, weekStart, weekday, type Slot, type WeekSettings } from "../src/plan/week.ts";
import { fixturePlan } from "./fixtures/plan.ts";
import { session } from "./fixtures/history.ts";

const d = calendarDate;
const at = (date: string, letter: SessionLetter): LoggedSession => session(d(date), letter);
const show = (s: Slot): string => (s.status === "done" ? `done ${s.letter} ${s.date}` : `${s.status} ${s.letter}`);
const week = (
  trainingDays: WeekSettings["trainingDays"],
  slotsPerWeek: WeekSettings["slotsPerWeek"] = 3,
  minSessionsPerWeek: WeekSettings["minSessionsPerWeek"] = 2,
) => ({
  trainingDays,
  slotsPerWeek,
  minSessionsPerWeek,
});

describe("weekStart, weekEnd and weekday", () => {
  const cases: ReadonlyArray<{ name: string; date: string; day: number; start: string; end: string }> = [
    { name: "Sunday is its own week start", date: "2026-01-04", day: 0, start: "2026-01-04", end: "2026-01-10" },
    { name: "Monday", date: "2026-01-05", day: 1, start: "2026-01-04", end: "2026-01-10" },
    { name: "Tuesday", date: "2026-01-06", day: 2, start: "2026-01-04", end: "2026-01-10" },
    { name: "Wednesday", date: "2026-01-07", day: 3, start: "2026-01-04", end: "2026-01-10" },
    { name: "Thursday", date: "2026-01-08", day: 4, start: "2026-01-04", end: "2026-01-10" },
    { name: "Friday", date: "2026-01-09", day: 5, start: "2026-01-04", end: "2026-01-10" },
    { name: "Saturday is its own week end", date: "2026-01-10", day: 6, start: "2026-01-04", end: "2026-01-10" },
    { name: "across a month boundary", date: "2026-04-01", day: 3, start: "2026-03-29", end: "2026-04-04" },
    { name: "across a year boundary", date: "2026-01-01", day: 4, start: "2025-12-28", end: "2026-01-03" },
    { name: "Saturday after New Year", date: "2026-01-03", day: 6, start: "2025-12-28", end: "2026-01-03" },
    { name: "leap day", date: "2024-02-29", day: 4, start: "2024-02-25", end: "2024-03-02" },
    { name: "across a leap February", date: "2024-03-02", day: 6, start: "2024-02-25", end: "2024-03-02" },
    { name: "end of year runs into January", date: "2026-12-31", day: 4, start: "2026-12-27", end: "2027-01-02" },
  ];

  for (const c of cases) {
    test(`${c.name}: ${c.date} is day ${c.day} of ${c.start} .. ${c.end}`, () =>
      expect([String(weekday(d(c.date))), String(weekStart(d(c.date))), String(weekEnd(d(c.date)))]).toEqual([String(c.day), c.start, c.end]));
  }
});

// The week of Sun 2026-01-04 .. Sat 2026-01-10; the week before starts Sun 2025-12-28.
describe("weekSlots", () => {
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: string; settings?: WeekSettings; slots: string[] }> = [
    { name: "no history on a Sunday starts at A", history: [], today: "2026-01-04", slots: ["next A", "open B", "open C"] },
    { name: "one done, today is a training day", history: [at("2026-01-04", "A")], today: "2026-01-05", slots: ["done A 2026-01-04", "next B", "open C"] },
    { name: "a session done today counts as done", history: [at("2026-01-05", "A")], today: "2026-01-05", slots: ["done A 2026-01-05", "next B", "open C"] },
    {
      name: "the minimum done midweek: the third slot is still next",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B")],
      today: "2026-01-07",
      slots: ["done A 2026-01-04", "done B 2026-01-05", "next C"],
    },
    {
      name: "Thursday is still a training day",
      history: [at("2026-01-04", "A"), at("2026-01-06", "B")],
      today: "2026-01-08",
      slots: ["done A 2026-01-04", "done B 2026-01-06", "next C"],
    },
    {
      name: "Friday with the minimum done: the third slot is optional, not missed",
      history: [at("2026-01-04", "A"), at("2026-01-06", "B")],
      today: "2026-01-09",
      slots: ["done A 2026-01-04", "done B 2026-01-06", "optional C"],
    },
    {
      name: "Friday with one done: one missed, then optional",
      history: [at("2026-01-05", "A")],
      today: "2026-01-09",
      slots: ["done A 2026-01-05", "missed B", "optional C"],
    },
    { name: "Friday with none done: the minimum is missed, the stretch slot optional", history: [], today: "2026-01-09", slots: ["missed A", "missed B", "optional C"] },
    { name: "Saturday with none done: no next", history: [at("2026-01-01", "C")], today: "2026-01-10", slots: ["missed A", "missed B", "optional C"] },
    {
      name: "all done midweek",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B"), at("2026-01-06", "C")],
      today: "2026-01-07",
      slots: ["done A 2026-01-04", "done B 2026-01-05", "done C 2026-01-06"],
    },
    {
      name: "all done, Friday has nothing missed",
      history: [at("2026-01-05", "A"), at("2026-01-06", "B"), at("2026-01-08", "C")],
      today: "2026-01-09",
      slots: ["done A 2026-01-05", "done B 2026-01-06", "done C 2026-01-08"],
    },
    {
      name: "more sessions than slots: the first slotsPerWeek are done",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B"), at("2026-01-06", "C"), at("2026-01-07", "A")],
      today: "2026-01-08",
      slots: ["done A 2026-01-04", "done B 2026-01-05", "done C 2026-01-06"],
    },
    {
      name: "gap crossing weeks: letter continues from last week's last session",
      history: [at("2025-12-29", "A"), at("2025-12-31", "B")],
      today: "2026-01-05",
      slots: ["next C", "open A", "open B"],
    },
    {
      name: "last week's Saturday is not this week's slot",
      history: [at("2026-01-03", "A")],
      today: "2026-01-04",
      slots: ["next B", "open C", "open A"],
    },
    { name: "multi-week gap: rotation still continues", history: [at("2025-12-01", "A")], today: "2026-01-05", slots: ["next B", "open C", "open A"] },
    {
      name: "done slots keep logged letters, the rest continue from the latest",
      history: [at("2025-12-30", "A"), at("2026-01-04", "C")],
      today: "2026-01-06",
      slots: ["done C 2026-01-04", "next A", "open B"],
    },
    {
      name: "custom trainingDays [0,2,4] on a Monday: open, no next",
      history: [],
      today: "2026-01-05",
      settings: week([0, 2, 4]),
      slots: ["open A", "open B", "open C"],
    },
    {
      name: "custom trainingDays [0,2,4] on a Tuesday: next",
      history: [at("2026-01-04", "A")],
      today: "2026-01-06",
      settings: week([0, 2, 4]),
      slots: ["done A 2026-01-04", "next B", "open C"],
    },
    {
      name: "custom trainingDays [0,1,2] on a Wednesday: past the last training day",
      history: [at("2026-01-04", "A")],
      today: "2026-01-07",
      settings: week([0, 1, 2]),
      slots: ["done A 2026-01-04", "missed B", "optional C"],
    },
    { name: "slotsPerWeek 1, nothing done", history: [], today: "2026-01-04", settings: week([0, 1, 2, 3, 4], 1), slots: ["next A"] },
    {
      name: "slotsPerWeek 1, done",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B")],
      today: "2026-01-06",
      settings: week([0, 1, 2, 3, 4], 1),
      slots: ["done A 2026-01-04"],
    },
    { name: "a minimum above slotsPerWeek counts as slotsPerWeek", history: [], today: "2026-01-09", settings: week([0, 1, 2, 3, 4], 1, 2), slots: ["missed A"] },
    {
      name: "minimum 1 on Friday with none done",
      history: [],
      today: "2026-01-09",
      settings: week([0, 1, 2, 3, 4], 3, 1),
      slots: ["missed A", "optional B", "optional C"],
    },
    {
      name: "slotsPerWeek 5 wraps the rotation",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B")],
      today: "2026-01-06",
      settings: week([0, 1, 2, 3, 4], 5),
      slots: ["done A 2026-01-04", "done B 2026-01-05", "next C", "open A", "open B"],
    },
    {
      name: "slotsPerWeek 5 with minimum 3 on Friday with one done",
      history: [at("2026-01-04", "A")],
      today: "2026-01-09",
      settings: week([0, 1, 2, 3, 4], 5, 3),
      slots: ["done A 2026-01-04", "missed B", "missed C", "optional A", "optional B"],
    },
    {
      name: "sessions dated after today are ignored",
      history: [at("2026-01-04", "A"), at("2026-01-06", "B"), at("2026-01-12", "C")],
      today: "2026-01-05",
      slots: ["done A 2026-01-04", "next B", "open C"],
    },
    {
      name: "same-date sessions keep input order",
      history: [at("2026-01-05", "B"), at("2026-01-05", "A")],
      today: "2026-01-05",
      slots: ["done B 2026-01-05", "done A 2026-01-05", "next B"],
    },
    {
      name: "history order does not matter, dates do",
      history: [at("2026-01-06", "B"), at("2026-01-04", "A")],
      today: "2026-01-06",
      slots: ["done A 2026-01-04", "done B 2026-01-06", "next C"],
    },
  ];

  for (const c of cases) {
    const settings = c.settings ?? DEFAULT_WEEK;
    const today = d(c.today);

    test(c.name, () => expect(weekSlots(c.history, settings, today).map(show)).toEqual(c.slots));

    const firstPending = c.slots.find((s) => !s.startsWith("done"));
    if (firstPending) {
      test(`${c.name}: first remaining letter is the engine's next session`, () => {
        const past = c.history.filter((s) => s.date <= today);
        expect(firstPending.split(" ")[1]).toBe(nextSession(past, fixturePlan, today).letter);
      });
    }
  }

  test("DEFAULT_WEEK is Sun-Thu with 3 slots and a minimum of 2", () =>
    expect(DEFAULT_WEEK).toEqual({ trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 3, minSessionsPerWeek: 2 }));
});

// Same week: Sun 2026-01-04 .. Sat 2026-01-10. DEFAULT_WEEK needs 2 sessions.
describe("weekNudge", () => {
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: string; settings?: WeekSettings; nudge: boolean }> = [
    { name: "Sunday with none done: 5 days for 2, no nudge", history: [], today: "2026-01-04", nudge: false },
    { name: "Wednesday with none done: Wed and Thu for 2, nudge", history: [], today: "2026-01-07", nudge: true },
    { name: "Wednesday with one done Monday: Wed and Thu for 1, no nudge", history: [at("2026-01-05", "A")], today: "2026-01-07", nudge: false },
    { name: "Wednesday with one done today: only Thu left for 1, nudge", history: [at("2026-01-07", "A")], today: "2026-01-07", nudge: true },
    { name: "Thursday with one done and today open: today's workout reaches 2, no nudge", history: [at("2026-01-05", "A")], today: "2026-01-08", nudge: false },
    { name: "Thursday with none done and today open: 2 is out of reach, no nudge", history: [], today: "2026-01-08", nudge: false },
    { name: "Thursday with one logged today: no day left, no nudge", history: [at("2026-01-08", "A")], today: "2026-01-08", nudge: false },
    { name: "Thursday after logging the second: no nudge", history: [at("2026-01-05", "A"), at("2026-01-08", "B")], today: "2026-01-08", nudge: false },
    { name: "Thursday with both logged today: no nudge", history: [at("2026-01-08", "A"), at("2026-01-08", "B")], today: "2026-01-08", nudge: false },
    { name: "Friday with none done: never", history: [], today: "2026-01-09", nudge: false },
    { name: "Friday with one done: never", history: [at("2026-01-05", "A")], today: "2026-01-09", nudge: false },
    { name: "Saturday with none done: never", history: [], today: "2026-01-10", nudge: false },
    { name: "all done midweek: no nudge", history: [at("2026-01-04", "A"), at("2026-01-05", "B"), at("2026-01-06", "C")], today: "2026-01-07", nudge: false },
    {
      name: "custom trainingDays [0,2,4] on a rest Monday with none done: Tue and Thu for 2, nudge",
      history: [],
      today: "2026-01-05",
      settings: week([0, 2, 4]),
      nudge: true,
    },
    {
      name: "custom trainingDays [0,2,4] on a rest Monday with one done: Tue and Thu for 1, no nudge",
      history: [at("2026-01-04", "A")],
      today: "2026-01-05",
      settings: week([0, 2, 4]),
      nudge: false,
    },
    {
      name: "repeated trainingDays [4,4,4] on Wednesday with one done: Thursday counts once and is needed, nudge",
      history: [at("2026-01-04", "A")],
      today: "2026-01-07",
      settings: week([4, 4, 4]),
      nudge: true,
    },
    {
      name: "repeated trainingDays [4,4,4] on Wednesday with none done: Thursday counts once, 2 is out of reach, no nudge",
      history: [],
      today: "2026-01-07",
      settings: week([4, 4, 4]),
      nudge: false,
    },
    {
      name: "minimum 3 of 5 on Wednesday with one done: Wed and Thu for 2, nudge",
      history: [at("2026-01-05", "A")],
      today: "2026-01-07",
      settings: week([0, 1, 2, 3, 4], 5, 3),
      nudge: true,
    },
    {
      name: "a minimum above slotsPerWeek counts as slotsPerWeek: Thursday for 1, no nudge",
      history: [],
      today: "2026-01-08",
      settings: week([0, 1, 2, 3, 4], 1, 2),
      nudge: false,
    },
  ];

  for (const c of cases) test(c.name, () => expect(weekNudge(c.history, c.settings ?? DEFAULT_WEEK, d(c.today))).toBe(c.nudge));
});

import { describe, expect, test } from "bun:test";
import { calendarDate, nextSession } from "../src/engine/index.ts";
import type { LoggedSession, SessionLetter } from "../src/engine/types.ts";
import { DEFAULT_WEEK, weekNudge, weekSlots, weekStart, type Slot, type WeekSettings } from "../src/plan/week.ts";
import { fixturePlan } from "./fixtures/plan.ts";
import { session } from "./fixtures/history.ts";

const d = calendarDate;
const at = (date: string, letter: SessionLetter): LoggedSession => session(d(date), letter);
const show = (s: Slot): string => (s.status === "done" ? `done ${s.letter} ${s.date}` : `${s.status} ${s.letter}`);

describe("weekStart", () => {
  const cases: ReadonlyArray<{ name: string; date: string; start: string }> = [
    { name: "Sunday is its own week start", date: "2026-01-04", start: "2026-01-04" },
    { name: "Monday", date: "2026-01-05", start: "2026-01-04" },
    { name: "Tuesday", date: "2026-01-06", start: "2026-01-04" },
    { name: "Wednesday", date: "2026-01-07", start: "2026-01-04" },
    { name: "Thursday", date: "2026-01-08", start: "2026-01-04" },
    { name: "Friday", date: "2026-01-09", start: "2026-01-04" },
    { name: "Saturday", date: "2026-01-10", start: "2026-01-04" },
    { name: "across a month boundary", date: "2026-04-01", start: "2026-03-29" },
    { name: "across a year boundary", date: "2026-01-01", start: "2025-12-28" },
    { name: "Saturday after New Year", date: "2026-01-03", start: "2025-12-28" },
    { name: "leap day", date: "2024-02-29", start: "2024-02-25" },
    { name: "across a leap February", date: "2024-03-02", start: "2024-02-25" },
    { name: "end of year stays in December", date: "2026-12-31", start: "2026-12-27" },
  ];

  for (const c of cases) test(`${c.name}: ${c.date} -> ${c.start}`, () => expect(String(weekStart(d(c.date)))).toBe(c.start));
});

// The week of Sun 2026-01-04 .. Sat 2026-01-10; the week before starts Sun 2025-12-28.
describe("weekSlots", () => {
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: string; settings?: WeekSettings; slots: string[] }> = [
    { name: "no history on a Sunday starts at A", history: [], today: "2026-01-04", slots: ["next A", "open B", "open C"] },
    { name: "one done, today is a training day", history: [at("2026-01-04", "A")], today: "2026-01-05", slots: ["done A 2026-01-04", "next B", "open C"] },
    { name: "a session done today counts as done", history: [at("2026-01-05", "A")], today: "2026-01-05", slots: ["done A 2026-01-05", "next B", "open C"] },
    {
      name: "Thursday is still a training day",
      history: [at("2026-01-04", "A"), at("2026-01-06", "B")],
      today: "2026-01-08",
      slots: ["done A 2026-01-04", "done B 2026-01-06", "next C"],
    },
    {
      name: "missed Thursday: Friday with 2 done leaves 1 missed",
      history: [at("2026-01-04", "A"), at("2026-01-06", "B")],
      today: "2026-01-09",
      slots: ["done A 2026-01-04", "done B 2026-01-06", "missed C"],
    },
    { name: "Saturday with none done: all missed, no next", history: [at("2026-01-01", "C")], today: "2026-01-10", slots: ["missed A", "missed B", "missed C"] },
    { name: "Friday with none done: all missed", history: [], today: "2026-01-09", slots: ["missed A", "missed B", "missed C"] },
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
      settings: { trainingDays: [0, 2, 4], slotsPerWeek: 3 },
      slots: ["open A", "open B", "open C"],
    },
    {
      name: "custom trainingDays [0,2,4] on a Tuesday: next",
      history: [at("2026-01-04", "A")],
      today: "2026-01-06",
      settings: { trainingDays: [0, 2, 4], slotsPerWeek: 3 },
      slots: ["done A 2026-01-04", "next B", "open C"],
    },
    {
      name: "custom trainingDays [0,1,2] on a Wednesday: past the last training day, missed",
      history: [at("2026-01-04", "A")],
      today: "2026-01-07",
      settings: { trainingDays: [0, 1, 2], slotsPerWeek: 3 },
      slots: ["done A 2026-01-04", "missed B", "missed C"],
    },
    { name: "slotsPerWeek 1, nothing done", history: [], today: "2026-01-04", settings: { trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 1 }, slots: ["next A"] },
    {
      name: "slotsPerWeek 1, done",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B")],
      today: "2026-01-06",
      settings: { trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 1 },
      slots: ["done A 2026-01-04"],
    },
    {
      name: "slotsPerWeek 5 wraps the rotation",
      history: [at("2026-01-04", "A"), at("2026-01-05", "B")],
      today: "2026-01-06",
      settings: { trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 5 },
      slots: ["done A 2026-01-04", "done B 2026-01-05", "next C", "open A", "open B"],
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

  test("DEFAULT_WEEK is Sun-Thu with 3 slots", () => expect(DEFAULT_WEEK).toEqual({ trainingDays: [0, 1, 2, 3, 4], slotsPerWeek: 3 }));
});

// Same week: Sun 2026-01-04 .. Sat 2026-01-10.
describe("weekNudge", () => {
  const cases: ReadonlyArray<{ name: string; history: LoggedSession[]; today: string; settings?: WeekSettings; nudge: boolean }> = [
    { name: "Sunday with 3 open: 5 days left, no nudge", history: [], today: "2026-01-04", nudge: false },
    { name: "Wednesday with 3 open: 2 days left, nudge", history: [], today: "2026-01-07", nudge: true },
    { name: "Thursday with 1 open: 1 day left, no nudge", history: [at("2026-01-04", "A"), at("2026-01-06", "B")], today: "2026-01-08", nudge: false },
    { name: "Thursday with 2 open: 1 day left, nudge", history: [at("2026-01-05", "A")], today: "2026-01-08", nudge: true },
    { name: "Friday with 3 missed: never nudge", history: [], today: "2026-01-09", nudge: false },
    { name: "Saturday with 3 missed: never nudge", history: [], today: "2026-01-10", nudge: false },
    { name: "Friday with 1 missed: never nudge", history: [at("2026-01-04", "A"), at("2026-01-06", "B")], today: "2026-01-09", nudge: false },
    { name: "Wednesday with one done today and 2 open: today does not count, nudge", history: [at("2026-01-07", "A")], today: "2026-01-07", nudge: true },
    { name: "Wednesday with one done Monday and 2 open: today counts, no nudge", history: [at("2026-01-05", "A")], today: "2026-01-07", nudge: false },
    {
      name: "custom trainingDays [0,2,4] on a rest Monday with 3 open: today does not count, nudge",
      history: [],
      today: "2026-01-05",
      settings: { trainingDays: [0, 2, 4], slotsPerWeek: 3 },
      nudge: true,
    },
    {
      name: "custom trainingDays [0,2,4] on a rest Monday with 2 open: Tue and Thu left, no nudge",
      history: [at("2026-01-04", "A")],
      today: "2026-01-05",
      settings: { trainingDays: [0, 2, 4], slotsPerWeek: 3 },
      nudge: false,
    },
    {
      name: "repeated trainingDays [4,4,4] on Wednesday with 3 open: Thursday counts once, nudge",
      history: [],
      today: "2026-01-07",
      settings: { trainingDays: [4, 4, 4], slotsPerWeek: 3 },
      nudge: true,
    },
    { name: "all done midweek: no nudge", history: [at("2026-01-04", "A"), at("2026-01-05", "B"), at("2026-01-06", "C")], today: "2026-01-07", nudge: false },
    {
      name: "all done on Thursday, the last today: no nudge",
      history: [at("2026-01-06", "A"), at("2026-01-07", "B"), at("2026-01-08", "C")],
      today: "2026-01-08",
      nudge: false,
    },
  ];

  for (const c of cases) test(c.name, () => expect(weekNudge(c.history, c.settings ?? DEFAULT_WEEK, d(c.today))).toBe(c.nudge));
});

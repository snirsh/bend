import { describe, expect, test } from "bun:test";
import { calendarDate } from "../../src/engine/dates.ts";
import { exerciseId, type CalendarDate } from "../../src/engine/types.ts";
import {
  change,
  liftTrends,
  NO_READS,
  parseProgress,
  progressView,
  reviewItems,
  reviewLog,
  series,
  stepReads,
  weekCounts,
  type Progress,
  type ProgressRead,
} from "../../src/app/progress.ts";
import type { Auth } from "../../src/app/server.ts";
import { day, ex, same, session, sets } from "../fixtures/history.ts";

const squat = exerciseId("smith-squat");
const row = exerciseId("chest-supported-row");
const bench = exerciseId("bench-press");
const d = (s: string): CalendarDate => calendarDate(s);
const top = (date: CalendarDate, weight: number, reps: number) => ({ date, weight, reps });

describe("liftTrends", () => {
  test("a session's top set is its heaviest set, then the one with the most reps", () => {
    const [trend] = liftTrends([session(day(1), "A", [ex(squat, sets([80, 10, 2], [82.5, 5, 1], [82.5, 6, 1], [80, 8, 2]))])]);
    expect(trend!.latest).toEqual(top(day(1), 82.5, 6));
    const [lighterFirst] = liftTrends([session(day(1), "A", [ex(squat, sets([80, 12, 2], [82.5, 3, 0]))])]);
    expect(lighterFirst!.latest).toEqual(top(day(1), 82.5, 3));
  });

  test("a set of 0 reps lifted nothing: it is never the top set, and a session of only such sets adds no point", () => {
    const [trend] = liftTrends([session(day(1), "A", [ex(squat, sets([100, 0, 0], [80, 8, 2]))]), session(day(3), "B", [ex(squat, sets([100, 0, 0]))])]);
    expect(trend!.points).toEqual([top(day(1), 80, 8)]);
  });

  test("one point per session that logged the lift, oldest first, whatever order the history is stored in", () => {
    const history = [10, 3, 7].map((n) => session(day(n), "A", [ex(squat, same(3, 70 + n, 8, 2))]));
    const [trend] = liftTrends(history);
    expect(trend!.points).toEqual([top(day(3), 73, 8), top(day(7), 77, 8), top(day(10), 80, 8)]);
    expect(trend!.latest).toEqual(top(day(10), 80, 8));
    expect(trend!.previous).toEqual(top(day(7), 77, 8));
  });

  test("sessions on the same date keep their stored order", () => {
    const [trend] = liftTrends([session(day(5), "A", [ex(squat, sets([85, 5, 1]))]), session(day(5), "B", [ex(squat, sets([80, 8, 2]))])]);
    expect(trend!.points).toEqual([top(day(5), 85, 5), top(day(5), 80, 8)]);
    expect(trend!.latest).toEqual(top(day(5), 80, 8));
  });

  test("after a single session there is no previous", () => {
    expect(liftTrends([session(day(1), "A", [ex(squat, sets([80, 8, 2]))])])[0]!.previous).toBeNull();
  });

  test("a lift logged with no sets is absent, and no history has no lifts", () => {
    expect(liftTrends([session(day(1), "A", [ex(squat, sets([80, 8, 2])), ex(bench, [])])]).map((t) => t.exerciseId)).toEqual([squat]);
    expect(liftTrends([])).toEqual([]);
  });

  test("the most recently logged lift comes first, and lifts from the same session by id", () => {
    const history = [session(day(2), "B", [ex(bench, sets([60, 8, 2]))]), session(day(1), "A", [ex(squat, sets([80, 8, 2])), ex(row, sets([60, 10, 2]))])];
    expect(liftTrends(history).map((t) => t.exerciseId)).toEqual([bench, row, squat]);
    const later = [...history, session(day(3), "C", [ex(squat, sets([82.5, 8, 2]))])];
    expect(liftTrends(later).map((t) => t.exerciseId)).toEqual([squat, bench, row]);
  });

  test("the best is the heaviest top set, then the most reps, and a tie keeps the session that first reached it", () => {
    const history = [
      session(day(1), "A", [ex(squat, sets([80, 8, 2]))]),
      session(day(3), "B", [ex(squat, sets([82.5, 6, 1]))]),
      session(day(5), "C", [ex(squat, sets([82.5, 6, 1]))]),
      session(day(7), "A", [ex(squat, sets([82.5, 5, 0]))]),
      session(day(9), "B", [ex(squat, sets([80, 12, 1]))]),
    ];
    expect(liftTrends(history)[0]!.best).toEqual(top(day(3), 82.5, 6));
  });
});

describe("change", () => {
  const trend = (...points: [number, number][]) => liftTrends(points.map(([w, r], i) => session(day(i), "A", [ex(squat, sets([w, r, 2]))])))[0]!;

  test("up, down, the same weight for more reps, and the same as last time", () => {
    expect(change(trend([80, 8], [82.5, 6]))).toEqual({ weight: 2.5, reps: -2 });
    expect(change(trend([82.5, 6], [80, 8]))).toEqual({ weight: -2.5, reps: 2 });
    expect(change(trend([80, 8], [80, 9]))).toEqual({ weight: 0, reps: 1 });
    expect(change(trend([80, 8], [80, 8]))).toEqual({ weight: 0, reps: 0 });
  });

  test("is null after the first session", () => {
    expect(change(trend([80, 8]))).toBeNull();
  });
});

describe("weekCounts", () => {
  // Wednesday 2026-01-07, in the week of Sunday 2026-01-04.
  const today = d("2026-01-07");
  const on = (...dates: string[]) => dates.map((date) => session(d(date), "A", [ex(squat, sets([80, 8, 2]))]));

  test("eight weeks, oldest first, each from its Sunday, ending with this week", () => {
    const weeks = weekCounts([], today);
    expect(weeks.map((w): string => w.start)).toEqual(["2025-11-16", "2025-11-23", "2025-11-30", "2025-12-07", "2025-12-14", "2025-12-21", "2025-12-28", "2026-01-04"]);
    expect(weeks.map((w) => w.current)).toEqual([false, false, false, false, false, false, false, true]);
    expect(weeks.every((w) => w.count === 0)).toBe(true);
  });

  test("counts every session in its week, Friday and Saturday too, with gaps, and more than three", () => {
    const history = on(
      "2025-11-15", // the Saturday before the first week: left out
      "2025-11-16",
      "2025-12-12", // Friday
      "2025-12-13", // Saturday: still the week of Dec 7
      "2025-12-14", // Sunday: a new week
      "2025-12-28",
      "2025-12-29",
      "2025-12-30",
      "2026-01-02",
      "2026-01-04",
      "2026-01-07",
      "2026-01-08", // after today: ignored
    );
    expect(weekCounts(history, today).map((w) => w.count)).toEqual([1, 0, 0, 2, 1, 0, 4, 2]);
  });

  test("two sessions on one day both count", () => {
    expect(weekCounts(on("2026-01-05", "2026-01-05"), today).at(-1)!.count).toBe(2);
  });

  test("weeks across a change of clocks still start on Sunday, in any time zone", () => {
    const tz = process.env.TZ;
    try {
      for (const zone of ["America/New_York", "Europe/Berlin", "Asia/Jerusalem", "UTC"]) {
        process.env.TZ = zone;
        // Clocks change on Sunday 2026-03-08 in New York and on Sunday 2026-03-29 in Berlin.
        const weeks = weekCounts(on("2026-03-07", "2026-03-08", "2026-03-14", "2026-03-28", "2026-03-29", "2026-03-31"), d("2026-03-31"), 5);
        expect(weeks.map((w): [string, number] => [w.start, w.count])).toEqual([
          ["2026-03-01", 1],
          ["2026-03-08", 2],
          ["2026-03-15", 0],
          ["2026-03-22", 1],
          ["2026-03-29", 2],
        ]);
      }
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

/** A body as GET /api/progress sends it (server/progress.ts). */
const rawRevision = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000001",
  author: "trainer",
  status: "proposed",
  reason: "Three sessions a week.\nKeep Thursday free.",
  effectiveWeek: "2026-01-11",
  createdAt: "2026-01-05T12:00:00.000Z",
  basedOn: null,
  current: false,
  ...over,
});
const rawNote = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000002",
  author: "trainer",
  weekStart: "2026-01-04",
  body: "Deload week.",
  createdAt: "2026-01-04T08:00:00.000Z",
  ...over,
});
const rawCheckin = (over: Record<string, unknown> = {}) => ({ date: "2026-01-06", sleepHours: 7.5, bodyweightKg: 72.4, ...over });
const body = (over: Record<string, unknown[]> = {}) => ({ revisions: [rawRevision()], weekNotes: [rawNote()], checkins: [rawCheckin()], ...over });

describe("parseProgress", () => {
  test("keeps each well-formed row with the fields the app shows", () => {
    expect(parseProgress(body())).toEqual({
      revisions: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          author: "trainer",
          status: "proposed",
          reason: "Three sessions a week.\nKeep Thursday free.",
          effectiveWeek: d("2026-01-11"),
          createdAt: "2026-01-05T12:00:00.000Z",
          current: false,
          basedOn: null,
        },
      ],
      weekNotes: [
        { id: "00000000-0000-4000-8000-000000000002", author: "trainer", weekStart: d("2026-01-04"), body: "Deload week.", createdAt: "2026-01-04T08:00:00.000Z" },
      ],
      checkins: [{ date: d("2026-01-06"), sleepHours: 7.5, bodyweightKg: 72.4 }],
    });
  });

  test("keeps a createdAt with or without milliseconds, and a current revision", () => {
    const parsed = parseProgress(
      body({ revisions: [rawRevision({ createdAt: "2026-01-05T12:00:00Z", current: true })], weekNotes: [rawNote({ createdAt: "2026-01-04T23:59:59.999Z" })] }),
    );
    expect(parsed.revisions.map((r) => [r.createdAt, r.current])).toEqual([["2026-01-05T12:00:00Z", true]]);
    expect(parsed.weekNotes.map((n) => n.createdAt)).toEqual(["2026-01-04T23:59:59.999Z"]);
  });

  test("keeps null values a row may have", () => {
    const parsed = parseProgress(
      body({ revisions: [rawRevision({ effectiveWeek: null })], checkins: [rawCheckin({ sleepHours: null }), rawCheckin({ bodyweightKg: null })] }),
    );
    expect(parsed.revisions[0]!.effectiveWeek).toBeNull();
    expect(parsed.checkins).toEqual([
      { date: d("2026-01-06"), sleepHours: null, bodyweightKg: 72.4 },
      { date: d("2026-01-06"), sleepHours: 7.5, bodyweightKg: null },
    ]);
  });

  // Each body sits in its own tuple: test.each spreads an array, and [] would arrive as no argument at all.
  test.each([[null], [undefined], ["progress"], [42], [[]], [{}], [{ revisions: "none", weekNotes: null, checkins: {} }]])("a body of %p is empty", (raw) => {
    expect(parseProgress(raw)).toEqual({ revisions: [], weekNotes: [], checkins: [] });
  });

  test.each([
    ["a revision that is not an object", "revisions", "a revision"],
    ["a revision with no id", "revisions", rawRevision({ id: "" })],
    ["a revision whose id is not text", "revisions", rawRevision({ id: 7 })],
    ["a revision by an unknown author", "revisions", rawRevision({ author: "coach" })],
    ["a revision with an unknown status", "revisions", rawRevision({ status: "rejected" })],
    ["a revision with an empty reason", "revisions", rawRevision({ reason: "  \n " })],
    ["a revision whose reason is not text", "revisions", rawRevision({ reason: { html: "<b>x</b>" } })],
    ["a revision with an impossible effectiveWeek", "revisions", rawRevision({ effectiveWeek: "2026-02-30" })],
    ["a revision with a createdAt that is not a time", "revisions", rawRevision({ createdAt: "yesterday" })],
    ["a revision with a createdAt of only a year", "revisions", rawRevision({ createdAt: "2026" })],
    ["a revision with a createdAt of one digit", "revisions", rawRevision({ createdAt: "1" })],
    ["a revision with a createdAt on an impossible date", "revisions", rawRevision({ createdAt: "2026-02-30T00:00:00Z" })],
    ["a revision with a createdAt at an impossible hour", "revisions", rawRevision({ createdAt: "2026-01-05T24:00:00.000Z" })],
    ["a revision with a createdAt in a local time", "revisions", rawRevision({ createdAt: "2026-01-05T12:00:00.000+02:00" })],
    ["a revision with no current", "revisions", rawRevision({ current: undefined })],
    ["a revision whose current is not a boolean", "revisions", rawRevision({ current: "true" })],
    ["a week note that is null", "weekNotes", null],
    ["a week note with no id", "weekNotes", rawNote({ id: undefined })],
    ["a week note by an unknown author", "weekNotes", rawNote({ author: "app" })],
    ["a week note with no week", "weekNotes", rawNote({ weekStart: null })],
    ["a week note whose week is not a date", "weekNotes", rawNote({ weekStart: "this week" })],
    ["a week note with an empty body", "weekNotes", rawNote({ body: "" })],
    ["a week note with a createdAt that is not a time", "weekNotes", rawNote({ createdAt: 1767513600000 })],
    ["a week note with a createdAt of only a year", "weekNotes", rawNote({ createdAt: "2026" })],
    ["a week note with a createdAt on an impossible date", "weekNotes", rawNote({ createdAt: "2026-02-30T00:00:00Z" })],
    ["a week note whose week starts on a Monday", "weekNotes", rawNote({ weekStart: "2026-01-05" })],
    ["a check-in with no date", "checkins", rawCheckin({ date: undefined })],
    ["a check-in with an impossible date", "checkins", rawCheckin({ date: "2026-13-01" })],
    ["a check-in with sleep as text", "checkins", rawCheckin({ sleepHours: "7" })],
    ["a check-in with negative sleep", "checkins", rawCheckin({ sleepHours: -1 })],
    ["a check-in with more than 24 hours of sleep", "checkins", rawCheckin({ sleepHours: 25 })],
    ["a check-in with no sleep key", "checkins", rawCheckin({ sleepHours: undefined })],
    ["a check-in with a bodyweight of 0", "checkins", rawCheckin({ bodyweightKg: 0 })],
    ["a check-in with an infinite bodyweight", "checkins", rawCheckin({ bodyweightKg: Infinity })],
    ["a check-in with a bodyweight that is not a number", "checkins", rawCheckin({ bodyweightKg: Number.NaN })],
  ])("drops %s and keeps the rest", (_label, list, bad) => {
    const good = { revisions: rawRevision, weekNotes: rawNote, checkins: rawCheckin }[list as "revisions" | "weekNotes" | "checkins"];
    const parsed = parseProgress(body({ [list as string]: [good({ id: "before", date: "2026-01-05" }), bad, good({ id: "after", date: "2026-01-07" })] }));
    expect(parsed[list as keyof Progress]).toHaveLength(2);
  });
});

describe("reviewLog", () => {
  const progress = (over: Partial<Record<"revisions" | "weekNotes", unknown[]>>) => parseProgress(body({ revisions: [], weekNotes: [], checkins: [], ...over }));

  test("week notes and revisions in one log, newest first, the same moment keeping each list's order, revisions first", () => {
    const log = reviewLog(
      progress({
        revisions: [rawRevision({ id: "r1", createdAt: "2026-01-02T09:00:00.000Z" }), rawRevision({ id: "r2", createdAt: "2026-01-05T09:00:00.000Z" })],
        weekNotes: [rawNote({ id: "n2", createdAt: "2026-01-05T09:00:00.000Z" }), rawNote({ id: "n1", createdAt: "2026-01-03T09:00:00.000Z" })],
      }),
    );
    expect(log.map((e) => [e.kind, e.id])).toEqual([
      ["revision", "r2"],
      ["week-note", "n2"],
      ["week-note", "n1"],
      ["revision", "r1"],
    ]);
    expect(log[1]).toEqual({ kind: "week-note", id: "n2", at: "2026-01-05T09:00:00.000Z", author: "trainer", weekStart: d("2026-01-04"), body: "Deload week." });
  });

  test("rows in the same millisecond keep the server's order, whatever their ids", () => {
    const at = "2026-01-05T09:00:00.000Z";
    const log = reviewLog(
      progress({
        revisions: [rawRevision({ id: "a", createdAt: at }), rawRevision({ id: "c", createdAt: at }), rawRevision({ id: "b", createdAt: at })],
        weekNotes: [rawNote({ id: "x", createdAt: at }), rawNote({ id: "z", createdAt: at })],
      }),
    );
    expect(log.map((e) => e.id)).toEqual(["a", "c", "b", "x", "z"]);
  });

  test("the current plan is the revision the server marks current, never one the app picks", () => {
    const at = "2026-01-05T09:00:00.000Z";
    const log = reviewLog(
      progress({
        revisions: [
          rawRevision({ id: "proposal", status: "proposed", createdAt: "2026-01-09T09:00:00.000Z" }),
          rawRevision({ id: "a3", status: "active", createdAt: at }),
          rawRevision({ id: "a2", status: "active", createdAt: at, current: true }),
          rawRevision({ id: "a1", status: "active", createdAt: "2026-01-01T09:00:00.000Z" }),
        ],
      }),
    );
    expect(log.flatMap((e) => (e.kind === "revision" && e.current ? [e.id] : []))).toEqual(["a2"]);
  });

  test("with no revision marked current nothing is current, even an active one", () => {
    const log = reviewLog(progress({ revisions: [rawRevision({ status: "proposed" }), rawRevision({ id: "active", status: "active" })] }));
    expect(log.some((e) => e.kind === "revision" && e.current)).toBe(false);
  });
});

describe("reviewItems", () => {
  const log = (...revisions: unknown[]) => reviewLog(parseProgress(body({ revisions, weekNotes: [rawNote({ createdAt: "2026-01-07T09:00:00.000Z" })], checkins: [] })));
  const REASON = "Add a third training day.\nKeep Thursday optional.";
  const proposal = rawRevision({ id: "proposal", status: "proposed", reason: REASON, effectiveWeek: "2026-01-11", createdAt: "2026-01-04T12:00:00.000Z" });
  const accepted = rawRevision({
    id: "active",
    status: "active",
    reason: REASON,
    effectiveWeek: "2026-01-11",
    createdAt: "2026-01-05T12:00:00.000Z",
    current: true,
    basedOn: "proposal",
  });
  const shape = (items: ReturnType<typeof reviewItems>["items"]) =>
    items.map((item) => (item.kind === "accepted" ? ["accepted", item.active.id, item.proposal.id] : [item.entry.id, item.repeat ? "line" : "text"]));

  test("a proposal and its acceptance with the same reason are one line under the current plan, and the text shows once", () => {
    const { current, items } = reviewItems(log(accepted, proposal));
    expect(current).toBe(REASON);
    expect(shape(items)).toEqual([
      ["00000000-0000-4000-8000-000000000002", "text"],
      ["accepted", "active", "proposal"],
    ]);
  });

  test("the same text with other spacing at its ends is the same text", () => {
    const { items } = reviewItems(log(accepted, { ...proposal, reason: `${REASON}\n` }));
    expect(shape(items).at(-1)).toEqual(["accepted", "active", "proposal"]);
  });

  test("a revision with other text keeps its text, and an older one with the current text is a line without it", () => {
    const older = rawRevision({ id: "older", status: "active", reason: REASON, createdAt: "2026-01-01T12:00:00.000Z" });
    const other = rawRevision({ id: "other", status: "proposed", reason: "Swap the row for a pull-down.", createdAt: "2026-01-06T12:00:00.000Z" });
    const { items } = reviewItems(log(other, accepted, proposal, older));
    expect(shape(items)).toEqual([
      ["00000000-0000-4000-8000-000000000002", "text"],
      ["other", "text"],
      ["accepted", "active", "proposal"],
      ["older", "line"],
    ]);
  });

  test("a current plan with no proposal of its text is a line without it", () => {
    const { current, items } = reviewItems(log(accepted, { ...proposal, reason: "Something else." }));
    expect(current).toBe(REASON);
    expect(shape(items).slice(1)).toEqual([
      ["active", "line"],
      ["proposal", "text"],
    ]);
  });

  test("a proposal made after the current plan, with its text, is not what it was accepted from", () => {
    const later = { ...proposal, id: "later", createdAt: "2026-01-06T12:00:00.000Z" };
    const { items } = reviewItems(log(later, accepted));
    expect(shape(items).slice(1)).toEqual([
      ["later", "line"],
      ["active", "line"],
    ]);
  });

  test("of two proposals with the current text, the one the plan was accepted from merges with it, and the other is a line", () => {
    const again = { ...proposal, id: "again", createdAt: "2026-01-04T18:00:00.000Z" };
    const { items } = reviewItems(log(accepted, again, proposal));
    expect(shape(items).slice(1)).toEqual([
      ["accepted", "active", "proposal"],
      ["again", "line"],
    ]);
  });

  test("a plan made active directly, with the text of an old proposal, is not shown as accepted from it", () => {
    const { items } = reviewItems(log({ ...accepted, basedOn: null }, proposal));
    expect(shape(items).slice(1)).toEqual([
      ["active", "line"],
      ["proposal", "line"],
    ]);
  });

  test("a basedOn that is not an id drops the revision", () => {
    expect(parseProgress(body({ revisions: [rawRevision({ basedOn: 7 })] })).revisions).toEqual([]);
  });

  test("with no current plan, every entry shows its text", () => {
    const { current, items } = reviewItems(log({ ...accepted, current: false }, proposal));
    expect(current).toBeNull();
    expect(shape(items).map(([, how]) => how)).toEqual(["text", "text", "text"]);
  });
});

describe("series", () => {
  test("one value per date, oldest first: a date's first row, the newest, wins and missing values are skipped", () => {
    const { checkins } = parseProgress(
      body({
        checkins: [
          rawCheckin({ date: "2026-01-07", sleepHours: null, bodyweightKg: 72.0 }),
          rawCheckin({ date: "2026-01-06", sleepHours: 8, bodyweightKg: 72.6 }),
          rawCheckin({ date: "2026-01-06", sleepHours: 6, bodyweightKg: 72.2 }),
          rawCheckin({ date: "2026-01-05", sleepHours: 7, bodyweightKg: null }),
        ],
      }),
    );
    expect(series(checkins, "sleepHours")).toEqual([
      { date: d("2026-01-05"), value: 7 },
      { date: d("2026-01-06"), value: 8 },
    ]);
    expect(series(checkins, "bodyweightKg")).toEqual([
      { date: d("2026-01-06"), value: 72.6 },
      { date: d("2026-01-07"), value: 72.0 },
    ]);
  });
});

describe("what Progress shows of GET /api/progress", () => {
  const signedIn = (): Auth => ({ kind: "signed-in" });
  const view = (auth: Auth, ...events: ProgressRead[]) => progressView(events.reduce(stepReads, NO_READS), auth);
  const start = (auth: Auth): ProgressRead => ({ kind: "start", auth });
  const answer = (auth: Auth, read: number, answered: unknown): ProgressRead => ({ kind: "answer", auth, read, body: answered });
  const close: ProgressRead = { kind: "close" };
  const empty = { revisions: [], weekNotes: [], checkins: [] };
  const full = body();

  test("signed in, it is loading before the first read starts and while it is out", () => {
    const auth = signedIn();
    expect(view(auth)).toEqual({ kind: "loading" });
    expect(view(auth, start(auth))).toEqual({ kind: "loading" });
  });

  test("a first read that fails shows failed, and so does a read that cannot run offline", () => {
    const auth = signedIn();
    expect(view(auth, start(auth), answer(auth, 1, null))).toEqual({ kind: "failed" });
    expect(view(auth, { kind: "offline", auth })).toEqual({ kind: "failed" });
  });

  test("while another read is still out, one failed read keeps it loading", () => {
    const auth = signedIn();
    expect(view(auth, start(auth), start(auth), answer(auth, 2, null))).toEqual({ kind: "loading" });
    expect(view(auth, start(auth), start(auth), answer(auth, 2, null), answer(auth, 1, null))).toEqual({ kind: "failed" });
  });

  test("an empty answer is loaded, with nothing in it", () => {
    const auth = signedIn();
    expect(view(auth, start(auth), answer(auth, 1, empty))).toEqual({ kind: "loaded", progress: empty });
  });

  test("what landed stays while a refresh is out and after it fails", () => {
    const auth = signedIn();
    const loaded = { kind: "loaded", progress: parseProgress(full) } as const;
    const landed = [start(auth), answer(auth, 1, full), close];
    expect(view(auth, ...landed, start(auth))).toEqual(loaded);
    expect(view(auth, ...landed, start(auth), answer(auth, 2, null))).toEqual(loaded);
    expect(view(auth, ...landed, { kind: "offline", auth })).toEqual(loaded);
  });

  test("reopened after a failed read, it is loading again until the new read answers", () => {
    const auth = signedIn();
    const failed = [start(auth), answer(auth, 1, null), close];
    expect(view(auth, ...failed)).toEqual({ kind: "loading" });
    expect(view(auth, ...failed, start(auth))).toEqual({ kind: "loading" });
  });

  test("another sign-in never shows what the last one read: it loads, then fails on its own reads", () => {
    const before = signedIn();
    const after = signedIn();
    const landed = [start(before), answer(before, 1, full)];
    expect(view(after, ...landed)).toEqual({ kind: "loading" });
    expect(view(after, start(before), answer(before, 1, null))).toEqual({ kind: "loading" });
    expect(view(after, ...landed, close, start(after), answer(after, 2, null))).toEqual({ kind: "failed" });
  });

  test("not signed in, it is off whatever was read before", () => {
    const auth = signedIn();
    const landed = [start(auth), answer(auth, 1, full)];
    for (const off of [{ kind: "signed-out", registered: true }, { kind: "local" }, { kind: "checking" }] as const) expect(view(off, ...landed)).toEqual({ kind: "off" });
  });
});

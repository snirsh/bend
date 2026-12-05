import { describe, expect, test } from "bun:test";
import {
  GAPS,
  localClock,
  gapOrders,
  madeUpVolume,
  weekSets,
  type Revision,
  waitsBehind,
  nextLetter,
  nudgeDue,
  nudgeText,
  reviewsDue,
  TIME_ZONE,
  bannedPhrases,
  weeklyDue,
  type AskOrder,
  type Checkin,
  type Clock,
  type Context,
  type Fact,
  type Note,
  type Pending,
  type Question,
  type Session,
} from "../../scripts/routine-core.ts";
import { calendarDate } from "../../src/engine/dates.ts";
import type { CalendarDate } from "../../src/engine/types.ts";
import type { Proposal } from "../../src/plan/revision.ts";
import { DEFAULT_WEEK, type WeekSettings } from "../../src/plan/week.ts";
import { fixturePlan } from "../fixtures/plan.ts";

const day = calendarDate;
const plain = (date: CalendarDate | null | undefined): string | null => date ?? null;
const at = (date: string, time: string): Clock => ({ date: day(date), minute: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) });

let counter = 0;
const id = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

const session = (date: string, fields: Partial<Session> = {}): Session => ({
  id: id(),
  date: day(date),
  label: "A",
  letter: "A",
  source: "sync",
  tags: [],
  recovery: null,
  note: null,
  sets: [{ exerciseOrder: 1, exerciseId: "synthetic-press", exerciseName: "synthetic-press", setNo: 1, weight: 31.5, weightBasis: null, reps: 9, rir: 2, done: true }],
  ...fields,
});
const note = (kind: Note["kind"], createdAt: string, fields: Partial<Note> = {}): Note => ({
  id: id(),
  author: "trainer",
  kind,
  sessionId: null,
  letter: null,
  weekStart: null,
  body: "Synthetic note",
  revisionId: null,
  createdAt,
  ...fields,
});
const question = (body: string, answers: readonly string[] = [], fields: Partial<Question> = {}): Question => ({
  id: id(),
  kind: "question",
  proposalId: null,
  proposal: null,
  body,
  options: null,
  context: null,
  createdAt: "2026-11-10T00:00:00.000Z",
  answers: answers.map((body, i) => ({ id: id(), body, createdAt: `2026-11-1${i + 1}T00:00:00.000Z` })),
  ...fields,
});
const fact = (key: string, status: Fact["status"] = "confirmed", createdAt = "2026-11-01T00:00:00.000Z"): Fact => ({
  key,
  value: "synthetic",
  status,
  source: "snir",
  asOf: null,
  createdAt,
});
const checkin = (date: string, sleepHours: number | null = 6.5): Checkin => ({ date: day(date), sleepHours, bodyweightKg: 70.4 });
const context = (fields: Partial<Context> = {}): Context => ({
  activePlan: null,
  pendingProposals: [],
  sessions: [],
  questions: [],
  facts: [],
  notes: [],
  checkins: [],
  ...fields,
});

describe("localClock", () => {
  test("reads the wall clock of the zone, whatever the machine's", () => {
    expect(localClock(new Date("2026-12-05T15:59:00Z"), TIME_ZONE)).toEqual({ date: day("2026-12-05"), minute: 17 * 60 + 59 });
    expect(localClock(new Date("2026-12-05T16:00:00Z"), TIME_ZONE)).toEqual({ date: day("2026-12-05"), minute: 18 * 60 });
    expect(localClock(new Date("2026-12-05T22:30:00Z"), TIME_ZONE)).toEqual({ date: day("2026-12-06"), minute: 30 });
  });

  test("an unknown zone is a RangeError", () => {
    expect(() => localClock(new Date("2026-12-05T16:00:00Z"), "Synthetic/Nowhere")).toThrow(RangeError);
  });

  // Israel's clocks go forward on Friday 2026-03-27 and back on Sunday 2026-10-25, so 15:00 UTC on a Saturday is 18:00
  // local in summer and 17:00 in winter.
  test.each([
    ["2026-03-21T15:00:00Z", "winter, before the clocks go forward", 17 * 60, null],
    ["2026-03-28T15:00:00Z", "summer, after they go forward", 18 * 60, "2026-03-29"],
    ["2026-10-24T15:00:00Z", "summer, before they go back", 18 * 60, "2026-10-25"],
    ["2026-10-31T15:00:00Z", "winter, after they go back", 17 * 60, null],
  ])("%s is Saturday %s, minute %d of the day: the weekly window opens for %p", (instant, _, minute, week) => {
    const clock = localClock(new Date(instant), TIME_ZONE);
    expect(clock).toEqual({ date: day(instant.slice(0, 10)), minute });
    expect(plain(weeklyDue(context(), clock, DEFAULT_WEEK)?.week)).toBe(week);
  });
});

describe("weeklyDue", () => {
  const due = (clock: Clock, ctx = context(), settings: WeekSettings = DEFAULT_WEEK) => weeklyDue(ctx, clock, settings);

  test.each([
    ["Saturday 17:59", at("2026-12-05", "17:59"), null],
    ["Saturday 18:00", at("2026-12-05", "18:00"), "2026-12-06"],
    ["Sunday, the first training day, until it ends", at("2026-12-06", "23:59"), "2026-12-06"],
    ["Monday", at("2026-12-07", "00:00"), null],
    ["Friday evening", at("2026-12-04", "20:00"), null],
  ])("with the default week, %s is due for %p", (_, clock, week) => {
    expect(plain(due(clock)?.week)).toBe(week);
  });

  test("with Monday and Wednesday as training days it opens on Sunday at 18:00 and ends with Monday", () => {
    const settings: WeekSettings = { trainingDays: [1, 3], slotsPerWeek: 2, minSessionsPerWeek: 2 };
    expect(due(at("2026-12-05", "18:00"), context(), settings)).toBeNull();
    expect(due(at("2026-12-06", "17:59"), context(), settings)).toBeNull();
    expect(plain(due(at("2026-12-06", "18:00"), context(), settings)?.week)).toBe("2026-12-06");
    expect(plain(due(at("2026-12-07", "23:59"), context(), settings)?.week)).toBe("2026-12-06");
    expect(due(at("2026-12-08", "00:00"), context(), settings)).toBeNull();
  });

  test("across the new year", () => {
    expect(plain(due(at("2026-12-26", "18:00"))?.week)).toBe("2026-12-27");
    const ctx = context({ sessions: [session("2026-12-26"), session("2026-12-31"), session("2027-01-01")], checkins: [checkin("2027-01-01"), checkin("2026-12-26")] });
    const order = due(at("2027-01-02", "18:00"), ctx);
    expect(order).toMatchObject({ week: "2027-01-03", summary: { ended: "2026-12-27", done: 2, slotsPerWeek: 3, minSessionsPerWeek: 2, trainingDays: [0, 1, 2, 3, 4] } });
    expect(order?.summary.sessions.map((s) => plain(s.date))).toEqual(["2026-12-31", "2027-01-01"]);
    expect(order?.summary.checkins.map((c) => plain(c.date))).toEqual(["2027-01-01"]);
    expect(plain(due(at("2027-01-03", "07:00"), ctx)?.week)).toBe("2027-01-03");
  });

  const saturday = at("2026-12-05", "18:00");
  const week = day("2026-12-06");
  const weekNote = (author: Note["author"] = "trainer") => note("week", "2026-12-05T16:10:00.000Z", { author, weekStart: week });
  const proposal = (fields: Partial<Pending> = {}): Pending => ({
    id: id(),
    author: "trainer",
    status: "proposed",
    reason: "Synthetic rationale",
    basedOn: null,
    effectiveWeek: week,
    trainingDays: [0, 1, 2, 3, 4],
    slotsPerWeek: 3,
    plan: fixturePlan as Pending["plan"],
    createdAt: "2026-12-05T16:11:00.000Z",
    questionId: null,
    verdict: null,
    ...fields,
  });
  const approval = (p: Pending) =>
    question("Plan for the week of 2026-12-06: accept or reject?", [], { kind: "plan-approval", proposalId: p.id, proposal: p, options: ["accept", "reject"] });

  test("with nothing stored it needs the note, a proposal and its approval question", () => {
    const order = due(saturday);
    expect(order).toMatchObject({ duty: "weekly", week, needs: ["note", "proposal", "approval"], activePlan: null });
    expect(order).not.toHaveProperty("proposalId");
    expect(Object.keys(order!.input)).toEqual(["note", "proposal"]);
  });

  test("once the week note and an approval question on a trainer proposal for the week exist, it is not due", () => {
    const p = proposal();
    expect(due(saturday, context({ notes: [weekNote()], questions: [approval(p)], pendingProposals: [{ ...p, questionId: id() }] }))).toBeNull();
  });

  test("an approval question on a proposal for another week does not count", () => {
    const other = proposal({ effectiveWeek: day("2026-11-29") });
    expect(due(saturday, context({ notes: [weekNote()], questions: [approval(other)] }))).toMatchObject({ needs: ["proposal", "approval"] });
  });

  test("with only the week note it needs a proposal and its approval question", () => {
    expect(due(saturday, context({ notes: [weekNote()] }))).toMatchObject({ needs: ["proposal", "approval"] });
  });

  test("a pending proposal for the week with no question needs only the question, naming it", () => {
    const p = proposal();
    const order = due(saturday, context({ notes: [weekNote()], pendingProposals: [p] }));
    expect(order).toMatchObject({ needs: ["approval"], proposalId: p.id });
    expect(order!.input).toEqual({});
  });

  test("a stored proposal that adds sets after a week below the minimum, or names an exercise unkindly, gets no question: a new proposal is due", () => {
    const active = { ...proposal(), author: "app", status: "active", effectiveWeek: null } as Revision;
    const bigger = proposal({ slotsPerWeek: 5 });
    const unkind = proposal({
      plan: { ...fixturePlan, catalog: fixturePlan.catalog.map((e, i) => (i === 0 ? { ...e, name: "Catch-up press" } : e)) } as Pending["plan"],
    });
    const scolding = proposal({ reason: "You fell behind, so fewer days." });
    for (const p of [bigger, unkind, scolding]) {
      const order = due(saturday, context({ activePlan: active, notes: [weekNote()], pendingProposals: [p] }));
      expect(order).toMatchObject({ needs: ["proposal", "approval"] });
      expect(order?.proposalId).toBeUndefined();
    }
  });

  test("Snir's own week note does not count", () => {
    expect(due(saturday, context({ notes: [weekNote("snir")] }))).toMatchObject({ needs: ["note", "proposal", "approval"] });
  });
});

describe("reviewsDue", () => {
  const today = at("2026-12-05", "09:00");

  test("with no sessions nothing is due", () => {
    expect(reviewsDue(context(), today)).toEqual([]);
  });

  test("the first session ever is its own recent history", () => {
    const s = session("2026-12-03");
    expect(reviewsDue(context({ sessions: [s] }), today)).toMatchObject([
      { duty: "session", session: s, recent: [s], needs: ["review", "next"], nextLetter: "B", command: `bun scripts/routine.ts session --session ${s.id} --file <path>` },
    ]);
  });

  test("an order carries the session with up to five before it, and the check-ins of the 14 days through it", () => {
    const sessions = ["2026-11-20", "2026-11-22", "2026-11-24", "2026-11-26", "2026-11-28", "2026-11-30", "2026-12-02"].map((d) =>
      session(d, { source: "import_xlsx", letter: null }),
    );
    const s = session("2026-12-04");
    const checkins = [checkin("2026-12-05"), checkin("2026-12-04"), checkin("2026-11-21"), checkin("2026-11-20")];
    const [order] = reviewsDue(context({ sessions: [...sessions, s], checkins }), today);
    expect(order!.recent.map((r) => plain(r.date))).toEqual(["2026-11-24", "2026-11-26", "2026-11-28", "2026-11-30", "2026-12-02", "2026-12-04"]);
    expect(order!.checkins.map((c) => plain(c.date))).toEqual(["2026-12-04", "2026-11-21"]);
  });

  test("a session with a trainer review and a next note after it is not due", () => {
    const s = session("2026-12-03");
    const notes = [note("review", "2026-12-03T18:00:00.000Z", { sessionId: s.id }), note("pre", "2026-12-03T18:00:00.000Z", { letter: "B" })];
    expect(reviewsDue(context({ sessions: [s], notes }), today)).toEqual([]);
  });

  test("a review with no next note after it needs only the next note", () => {
    const s = session("2026-12-03");
    const notes = [note("pre", "2026-12-02T08:00:00.000Z", { letter: "A" }), note("review", "2026-12-03T18:00:00.000Z", { sessionId: s.id })];
    expect(reviewsDue(context({ sessions: [s], notes }), today)).toMatchObject([{ needs: ["next"], input: { next: expect.any(String) } }]);
  });

  test("a next note belongs to one review: a later review's note does not complete an earlier one, a nudge counts for none", () => {
    const [first, second] = [session("2026-12-02"), session("2026-12-03", { letter: "B" })];
    const reviews = [note("review", "2026-12-02T18:00:00.000Z", { sessionId: first.id }), note("review", "2026-12-03T18:00:00.000Z", { sessionId: second.id })];
    const nextForSecond = note("pre", "2026-12-03T18:00:01.000Z", { letter: "C" });
    const nudge = note("pre", "2026-12-03T06:00:00.000Z", { letter: "B", body: nudgeText("B") });
    const due = reviewsDue(context({ sessions: [first, second], notes: [...reviews, nudge, nextForSecond] }), today);
    expect(due.map((o) => [o.session.id, o.needs])).toEqual([[first.id, ["next"]]]);
  });

  test("with two reviews waiting, only the later one is offered its next note; once written, the earlier one is", () => {
    const [first, second] = [session("2026-12-02"), session("2026-12-03", { letter: "B" })];
    const reviews = [note("review", "2026-12-02T18:00:00.000Z", { sessionId: first.id }), note("review", "2026-12-03T18:00:00.000Z", { sessionId: second.id })];
    const due = (notes: readonly Note[]) => reviewsDue(context({ sessions: [first, second], notes }), today).map((o) => [o.session.id, o.needs]);
    expect(due(reviews)).toEqual([[second.id, ["next"]]]);
    expect(waitsBehind(context({ sessions: [first, second], notes: reviews }), first)).toBe(second.id);
    const afterSecond = [...reviews, note("pre", "2026-12-04T08:00:00.000Z", { letter: "C" })];
    expect(due(afterSecond)).toEqual([[first.id, ["next"]]]);
    expect(waitsBehind(context({ sessions: [first, second], notes: afterSecond }), first)).toBeNull();
    expect(due([...afterSecond, note("pre", "2026-12-04T08:05:00.000Z", { letter: "C" })])).toEqual([]);
  });

  test("a review of a spreadsheet session, which the routine never follows up, does not hold back an app session's next note", () => {
    const app = session("2026-12-02");
    const sheet = session("2026-12-03", { source: "import_xlsx", label: "Sheet", letter: null });
    const notes = [note("review", "2026-12-02T18:00:00.000Z", { sessionId: app.id }), note("review", "2026-12-03T18:00:00.000Z", { sessionId: sheet.id })];
    const ctx = context({ sessions: [app, sheet], notes });
    expect(reviewsDue(ctx, today).map((o) => [o.session.id, o.needs])).toEqual([[app.id, ["next"]]]);
    expect(waitsBehind(ctx, app)).toBeNull();
    const followed = context({ sessions: [app, sheet], notes: [...notes, note("pre", "2026-12-04T08:00:00.000Z", { letter: "B" })] });
    expect(reviewsDue(followed, today)).toEqual([]);
  });

  test("a review that waits for its next note stays due after the review window", () => {
    const old = session("2026-11-20");
    expect(reviewsDue(context({ sessions: [old], notes: [note("review", "2026-11-20T18:00:00.000Z", { sessionId: old.id })] }), today)).toMatchObject([
      { session: { id: old.id }, needs: ["next"] },
    ]);
  });

  test("a next note written on a retry after a later review completes the earlier review", () => {
    const [first, second] = [session("2026-12-02"), session("2026-12-03", { letter: "B" })];
    const notes = [
      note("review", "2026-12-02T18:00:00.000Z", { sessionId: first.id }),
      note("review", "2026-12-03T18:00:00.000Z", { sessionId: second.id }),
      note("pre", "2026-12-03T18:00:01.000Z", { letter: "C" }),
      note("pre", "2026-12-04T08:00:00.000Z", { letter: "C" }),
    ];
    expect(reviewsDue(context({ sessions: [first, second], notes }), today)).toEqual([]);
  });

  test("Snir's own review does not count", () => {
    const s = session("2026-12-03");
    const notes = [note("review", "2026-12-03T18:00:00.000Z", { sessionId: s.id, author: "snir" }), note("pre", "2026-12-03T18:01:00.000Z", { author: "snir" })];
    expect(reviewsDue(context({ sessions: [s], notes }), today)).toMatchObject([{ needs: ["review", "next"] }]);
  });

  test("a spreadsheet session is never due", () => {
    expect(reviewsDue(context({ sessions: [session("2026-12-03", { source: "import_xlsx", letter: null })] }), today)).toEqual([]);
  });

  test("a session is due for 7 days, its own date included", () => {
    const sessions = [session("2026-11-28"), session("2026-11-29")];
    expect(reviewsDue(context({ sessions }), today).map((o) => plain(o.session.date))).toEqual(["2026-11-29"]);
  });

  test.each([
    ["A then C", ["A", "C"], "A"],
    ["B", ["B"], "C"],
    ["C, then a session with no letter", ["C", null], "A"],
    ["only sessions with no letter", [null, null], "A"],
    ["no sessions", [], "A"],
  ] as const)("after %s the next letter is %s", (_, letters, next) => {
    const sessions = letters.map((letter, i) => session(`2026-12-0${i + 1}`, letter === null ? { source: "import_xlsx", letter: null } : { letter }));
    expect(nextLetter(context({ sessions }))).toBe(next);
  });

  test("a spreadsheet session never sets the rotation, so spreadsheet-only history starts at A, and a nudge then names no letter", () => {
    const sheet = (date: string, letter: "A" | "B" | "C") => session(date, { source: "import_xlsx", label: letter, letter });
    expect(nextLetter(context({ sessions: [session("2026-11-29"), sheet("2026-11-30", "B")] }))).toBe("B");
    expect(nextLetter(context({ sessions: [sheet("2026-11-30", "B")] }))).toBe("A");
    expect(nudgeDue(context({ sessions: [sheet("2026-11-29", "B")] }), at("2026-12-02", "09:00"), DEFAULT_WEEK, TIME_ZONE)).toMatchObject({ letter: null });
  });
});

describe("nudgeDue", () => {
  const nudge = (date: string, sessions: readonly Session[], notes: readonly Note[] = []) =>
    nudgeDue(context({ sessions, notes }), at(date, "08:00"), DEFAULT_WEEK, TIME_ZONE);

  test("on a rest day there is none", () => {
    expect(nudge("2026-12-04", [session("2026-11-29")])).toBeNull();
  });

  test("on a day with a session there is none", () => {
    expect(nudge("2026-12-02", [session("2026-11-29"), session("2026-12-02")])).toBeNull();
  });

  test("once the week's slots are full there is none", () => {
    expect(nudge("2026-12-03", [session("2026-11-29"), session("2026-11-30"), session("2026-12-01")])).toBeNull();
  });

  test("when the training day before today had a session there is none", () => {
    expect(nudge("2026-12-02", [session("2026-12-01")])).toBeNull();
  });

  test("only the latest training day before today counts, never an older one", () => {
    expect(nudge("2026-12-03", [session("2026-12-02")])).toBeNull();
    expect(nudge("2026-12-02", [session("2026-11-29", { letter: "B" })])).toEqual({
      duty: "nudge",
      day: day("2026-12-01"),
      letter: "C",
      body: nudgeText("C"),
      command: "bun scripts/routine.ts nudge",
    });
  });

  test("with no lettered session in view it offers a shorter workout and names no letter", () => {
    expect(nudge("2026-12-02", [])).toMatchObject({ letter: null, body: nudgeText(null) });
    expect(nudgeText(null)).toBe("Short on time? A shorter workout still counts: the first two exercises, then call it a day.");
  });

  test("on Sunday after a quiet Thursday there is none: last week's days never count", () => {
    expect(nudge("2026-12-06", [session("2026-11-29")])).toBeNull();
  });

  const week = day("2026-11-29");
  test.each([
    ["the nudge, written the next morning", "2026-12-02T06:00:00.000Z", null],
    ["a note written after midnight local, though still the day before in UTC", "2026-12-01T22:30:00.000Z", null],
    ["the weekly note, written before the week", "2026-11-28T16:30:00.000Z", "2026-12-01"],
    ["a note written on that day itself", "2026-12-01T10:00:00.000Z", "2026-12-01"],
  ])("a trainer week note that is %s, created %s, leaves a nudge for %p", (_, createdAt, nudged) => {
    expect(plain(nudge("2026-12-02", [session("2026-11-29")], [note("week", createdAt, { weekStart: week })])?.day)).toBe(nudged);
  });

  test("a second quiet day gets no second nudge while the first is still the newest note for that workout", () => {
    const first = note("pre", "2026-12-01T06:00:00.000Z", { letter: "B", body: nudgeText("B") });
    expect(nudge("2026-12-03", [session("2026-11-29")], [first])).toBeNull();
    const focus = note("pre", "2026-12-02T08:00:00.000Z", { letter: "B", body: "Synthetic focus for B." });
    expect(nudge("2026-12-03", [session("2026-11-29")], [first, focus])?.day).toBe(day("2026-12-02"));
  });

  test("a trainer note for another workout's letter, written after the quiet day, is not its nudge", () => {
    expect(plain(nudge("2026-12-02", [session("2026-11-29")], [note("pre", "2026-12-02T06:00:00.000Z", { letter: "C" })])?.day)).toBe("2026-12-01");
  });

  test.each([
    ["after the quiet day, counts as its nudge", "2026-12-02T06:00:00.000Z", null],
    ["on the quiet day itself, does not", "2026-12-01T10:00:00.000Z", "2026-12-01"],
  ])("a trainer note for the next workout written %s", (_, createdAt, nudged) => {
    expect(plain(nudge("2026-12-02", [session("2026-11-29")], [note("pre", createdAt, { letter: "B" })])?.day)).toBe(nudged);
  });
});

describe("madeUpVolume", () => {
  const active = { plan: fixturePlan, slotsPerWeek: 3 } as unknown as Revision;
  const summary = (done: number) => ({ ...DEFAULT_WEEK, ended: day("2026-11-29"), sessions: [], checkins: [], done });
  const proposed = (slotsPerWeek: 1 | 2 | 3 | 4 | 5, extraSets = 0): Proposal => ({
    rationale: "Synthetic.",
    trainingDays: [0, 1, 2, 3, 4],
    slotsPerWeek,
    plan: { ...fixturePlan, catalog: fixturePlan.catalog.map((e, i) => (i === 0 ? { ...e, sets: e.sets + extraSets } : e)) },
  });
  const before = weekSets(fixturePlan, 3);

  test("after a week below the minimum, more sets a week are refused", () => {
    expect(madeUpVolume(summary(1), active, proposed(3, 1))).toMatch(/^must not add sets after a week below its minimum: [\d.]+ sets a week, up from /);
    expect(madeUpVolume(summary(1), active, proposed(4))).toBe(
      `must not add sets after a week below its minimum: ${weekSets(fixturePlan, 4)} sets a week, up from ${before}`,
    );
  });

  test("the same or fewer sets pass, and so does any change after a week that reached the minimum", () => {
    expect(madeUpVolume(summary(1), active, proposed(3))).toBeNull();
    expect(madeUpVolume(summary(1), active, proposed(2))).toBeNull();
    expect(madeUpVolume(summary(2), active, proposed(4, 1))).toBeNull();
  });

  test("with no readable active plan there is no baseline", () => {
    expect(madeUpVolume(summary(0), null, proposed(5, 3))).toBeNull();
    expect(madeUpVolume(summary(0), { ...active, plan: {} } as Revision, proposed(5, 3))).toBeNull();
  });
});

describe("bannedPhrases", () => {
  test.each([
    ["Time to make up for Monday.", ["make up"]],
    ["A make-up session.", ["make-up"]],
    ["Makeup day.", ["Makeup"]],
    ["Catch up on Thursday.", ["Catch up"]],
    ["A catch-up set.", ["catch-up"]],
    ["You are behind this week.", ["behind"]],
    ["You missed Tuesday.", ["missed"]],
    ["Add an extra set.", ["extra set"]],
    ["Two extra sets today.", ["extra sets"]],
    ["Some extra volume.", ["extra volume"]],
    ["Double up tomorrow.", ["Double up"]],
    ["No penalty.", ["penalty"]],
    ["Nothing will penalize you.", ["penalize"]],
    ["You missed a day, so catch up.", ["catch up", "missed"]],
    ["A make\u2011up set.", ["make-up"]],
    ["A catch\u2013up day.", ["catch-up"]],
    ["Double\u2014up today.", ["Double-up"]],
    ["You are be\u00adhind.", ["behind"]],
    ["We will make\u200bup the volume.", ["makeup"]],
    ["You are be\u2060hind.", ["behind"]],
    ["You mis\u200csed it.", ["missed"]],
    ["A catch\uff0dup day.", ["catch-up"]],
    ["Do the extra\u2060sets.", ["extrasets"]],
    ["Making up for it.", ["Making up"]],
    ["Catching up on sets.", ["Catching up"]],
    ["Doubling up tomorrow.", ["Doubling up"]],
    ["You caught up nicely.", ["caught up"]],
    ["We can make it up on Thursday.", ["make it up"]],
    ["We will make those sets up later.", ["make those sets up"]],
    ["We can make some of it up on Thursday.", ["make some of it up"]],
    ["We will make Monday up on Wednesday.", ["make Monday up"]],
    ["Let us catch back up this week.", ["catch back up"]],
    ["Add an extra two sets on the press.", ["extra two sets"]],
    ["An extra couple of sets.", ["extra couple of sets"]],
    ["Thursday made up for it.", ["made up"]],
    ["You doubled up.", ["doubled up"]],
    ["No longer be\u034fhind.", ["behind"]],
    ["Mis\ufe0fsed days.", ["Missed"]],
    ["A catch\u3164up day.", ["catchup"]],
    ["A catch\u2043up day.", ["catch-up"]],
  ])("%p is refused for %p", (text, phrases) => {
    expect(bannedPhrases(text)).toEqual(phrases);
  });

  test("a neutral sentence, the nudge and every gap question and option pass", () => {
    const texts = [
      "Good depth on the synthetic press; the setup was dismissed as fine.",
      "Make sure you warm up first.",
      "Make the first set a light one, then build up.",
      "Take extra rest between sets.",
      "That made the set feel easy; ease up next time.",
      ...(["A", "B", "C", null] as const).map(nudgeText),
      ...GAPS.flatMap((g) => [g.body, ...g.options]),
    ];
    expect(texts.filter((t) => bannedPhrases(t).length > 0)).toEqual([]);
  });
});

describe("gapOrders", () => {
  const [goal, minutes, sleep, limits] = GAPS;
  const ask = (gap: (typeof GAPS)[number]): AskOrder => ({ duty: "ask", key: gap.key, body: gap.body, options: gap.options, command: "bun scripts/routine.ts gaps" });

  test("with nothing stored it asks the first gap", () => {
    expect(gapOrders(context())).toEqual([ask(goal!)]);
  });

  test("a fact under a gap's key, or one of its aliases, answers it", () => {
    expect(gapOrders(context({ facts: [fact("goal")] }))).toEqual([ask(minutes!)]);
    expect(gapOrders(context({ facts: [fact("goals"), fact("session_length")] }))).toEqual([ask(sleep!)]);
  });

  test("a check-in with sleep hours answers the sleep gap", () => {
    const facts = [fact("goal"), fact("session_minutes")];
    expect(gapOrders(context({ facts, checkins: [checkin("2026-12-01", 7.25)] }))).toEqual([ask(limits!)]);
    expect(gapOrders(context({ facts, checkins: [checkin("2026-12-01", null)] }))).toEqual([ask(sleep!)]);
  });

  test("an answer newer than an inferred fact is a fact order; one older than the fact is already recorded", () => {
    const inferred = fact("goal", "inferred", "2026-11-20T00:00:00.000Z");
    const answered = (at: string) => question(goal!.body, ["Get stronger"], { answers: [{ id: id(), body: "Get stronger", createdAt: at }] });
    expect(gapOrders(context({ facts: [inferred], questions: [answered("2026-11-25T00:00:00.000Z")] }))).toMatchObject([
      { duty: "fact", key: "goal", answer: "Get stronger" },
      { duty: "ask", key: "session_minutes" },
    ]);
    expect(gapOrders(context({ facts: [inferred], questions: [answered("2026-11-10T00:00:00.000Z")] }))).toEqual([ask(minutes!)]);
  });

  test("a retracted fact leaves the gap to ask", () => {
    expect(gapOrders(context({ facts: [fact("goal", "retracted")] }))).toEqual([ask(goal!)]);
  });

  test("an open question of either kind holds every question back", () => {
    expect(gapOrders(context({ questions: [question("Synthetic open question?")] }))).toEqual([]);
    expect(gapOrders(context({ questions: [question("Synthetic plan?", [], { kind: "plan-approval" })] }))).toEqual([]);
    expect(gapOrders(context({ questions: [question("Synthetic answered question?", ["yes"])] }))).toEqual([ask(goal!)]);
  });

  test("an answered gap question with no fact gives a fact order and is not asked again", () => {
    const asked = question(goal!.body, ["Synthetic goal"]);
    expect(gapOrders(context({ questions: [asked] }))).toEqual([
      { duty: "fact", key: "goal", questionId: asked.id, question: goal!.body, answer: "Synthetic goal", command: "bun scripts/routine.ts fact --file <path>" },
      ask(minutes!),
    ]);
  });

  test("an answer older than the fact's retraction is not stored again, and the gap is asked again", () => {
    const asked = question(goal!.body, ["Synthetic goal"]);
    expect(gapOrders(context({ questions: [asked], facts: [fact("goal", "retracted", "2026-11-20T00:00:00.000Z")] }))).toEqual([ask(goal!)]);
    expect(gapOrders(context({ questions: [asked], facts: [fact("goal", "retracted", "2026-11-05T00:00:00.000Z")] }))).toMatchObject([
      { duty: "fact", key: "goal" },
      ask(minutes!),
    ]);
  });

  test("every gap offers two to four answers", () => {
    expect(GAPS.map((g) => g.options.length).filter((n) => n < 2 || n > 4)).toEqual([]);
  });
});

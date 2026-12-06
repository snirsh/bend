import { describe, expect, test } from "bun:test";
import { calendarDate } from "../../src/engine/dates.ts";
import type { Auth } from "../../src/app/server.ts";
import { land, shownFor, type Landed } from "../../src/app/reads.ts";
import { notesFor, parseFeedNotes, parsePlanApprovals, type TrainerNote } from "../../src/app/trainer-notes.ts";

/** A note as the feed lists it (server/trainer.ts on the trainer branch). */
const raw = (over: Record<string, unknown> = {}) => ({
  id: "6f1c2a9e-0000-4000-8000-000000000001",
  author: "trainer",
  kind: "pre",
  sessionId: null,
  letter: "A",
  weekStart: null,
  body: "Slow the squat down.\nThree seconds on the way down.",
  revisionId: null,
  createdAt: "2026-01-05T12:00:00.000Z",
  ...over,
});

const feed = (...notes: unknown[]) => ({ activePlan: null, pendingProposals: [], notes, openQuestions: [] });

describe("parseFeedNotes", () => {
  test("keeps a trainer note with the fields the app shows", () => {
    expect(parseFeedNotes(feed(raw()))).toEqual([
      {
        id: "6f1c2a9e-0000-4000-8000-000000000001",
        kind: "pre",
        letter: "A",
        weekStart: null,
        body: "Slow the squat down.\nThree seconds on the way down.",
        createdAt: "2026-01-05T12:00:00.000Z",
      },
    ]);
  });

  test("keeps a week note and a review note with no letter", () => {
    const notes = parseFeedNotes(
      feed(raw({ id: "w", kind: "week", letter: null, weekStart: "2026-01-04" }), raw({ id: "r", kind: "review", letter: null, sessionId: "s" })),
    );
    expect(notes.map((n) => [n.id, n.kind, n.letter, n.weekStart])).toEqual([
      ["w", "week", null, "2026-01-04"],
      ["r", "review", null, null],
    ]);
  });

  // Each body sits in its own tuple: test.each spreads an array, and [] would arrive as no argument at all.
  test.each([[null], [undefined], ["notes"], [42], [[]], [{}], [{ notes: "not a list" }], [{ notes: null }]])("a body of %p has no notes", (body) => {
    expect(parseFeedNotes(body)).toEqual([]);
  });

  test.each([
    ["not an object", "a note"],
    ["null", null],
    ["a note Snir wrote", raw({ author: "snir" })],
    ["no author", raw({ author: undefined })],
    ["an empty body", raw({ body: "" })],
    ["a body of spaces", raw({ body: "  \n " })],
    ["a body that is not text", raw({ body: { html: "<b>x</b>" } })],
    ["an M-style label", raw({ letter: "M" })],
    ["a lowercase letter", raw({ letter: "a" })],
    ["a missing letter", raw({ letter: undefined })],
    ["an impossible weekStart", raw({ kind: "week", letter: null, weekStart: "2026-02-30" })],
    ["a weekStart that is not a date", raw({ kind: "week", letter: null, weekStart: "this week" })],
    ["an unknown kind", raw({ kind: "reminder" })],
    ["no id", raw({ id: "" })],
    ["an id that is not text", raw({ id: 7 })],
    ["a createdAt that is not a time", raw({ createdAt: "yesterday" })],
  ])("drops %s and keeps the rest", (_label, bad) => {
    expect(parseFeedNotes(feed(raw({ id: "before" }), bad, raw({ id: "after" }))).map((n) => n.id)).toEqual(["before", "after"]);
  });
});

describe("notesFor", () => {
  // Wednesday 2026-01-07, in the week of Sunday 2026-01-04.
  const wednesday = calendarDate("2026-01-07");
  const note = (id: string, createdAt: string, over: Partial<TrainerNote> = {}): TrainerNote => ({
    id,
    kind: "pre",
    letter: "A",
    weekStart: null,
    body: id,
    createdAt,
    ...over,
  });
  const ids = (notes: readonly TrainerNote[]) => notes.map((n) => n.id);

  test("notes for the session's letter and this week's notes, newest first, two at most", () => {
    const notes = [
      note("a-old", "2026-01-01T09:00:00.000Z"),
      note("week", "2026-01-04T09:00:00.000Z", { kind: "week", letter: null, weekStart: calendarDate("2026-01-04") }),
      note("a-new", "2026-01-06T09:00:00.000Z"),
      note("b", "2026-01-07T09:00:00.000Z", { letter: "B" }),
    ];
    expect(ids(notesFor(notes, "A", wednesday))).toEqual(["a-new", "week"]);
    expect(ids(notesFor(notes, "A", wednesday, 5))).toEqual(["a-new", "week", "a-old"]);
    expect(ids(notesFor(notes, "B", wednesday))).toEqual(["b", "week"]);
    expect(ids(notesFor(notes, "C", wednesday))).toEqual(["week"]);
  });

  test("a week note belongs to its week alone, Sunday to Saturday", () => {
    const notes = [
      note("last-week", "2026-01-01T09:00:00.000Z", { kind: "week", letter: null, weekStart: calendarDate("2025-12-28") }),
      note("this-week", "2026-01-03T09:00:00.000Z", { kind: "week", letter: null, weekStart: calendarDate("2026-01-04") }),
      note("next-week", "2026-01-05T09:00:00.000Z", { kind: "week", letter: null, weekStart: calendarDate("2026-01-11") }),
    ];
    for (const day of ["2026-01-04", "2026-01-07", "2026-01-10"]) expect(ids(notesFor(notes, "A", calendarDate(day)))).toEqual(["this-week"]);
    expect(ids(notesFor(notes, "A", calendarDate("2026-01-11")))).toEqual(["next-week"]);
  });

  test("a week note with a letter still matches only its week", () => {
    const notes = [
      note("old-week-A", "2026-01-01T09:00:00.000Z", { kind: "week", letter: "A", weekStart: calendarDate("2025-12-28") }),
      note("this-week-B", "2026-01-03T09:00:00.000Z", { kind: "week", letter: "B", weekStart: calendarDate("2026-01-04") }),
    ];
    expect(ids(notesFor(notes, "A", wednesday))).toEqual(["this-week-B"]);
    expect(ids(notesFor(notes, "A", calendarDate("2025-12-28")))).toEqual(["old-week-A"]);
  });

  test("a review note tied to a session but no letter never matches", () => {
    expect(notesFor([note("review", "2026-01-06T09:00:00.000Z", { kind: "review", letter: null })], "A", wednesday)).toEqual([]);
  });

  test("leaves the list it was given in its order", () => {
    const notes = [note("old", "2026-01-01T09:00:00.000Z"), note("new", "2026-01-06T09:00:00.000Z")];
    notesFor(notes, "A", wednesday);
    expect(ids(notes)).toEqual(["old", "new"]);
  });
});

describe("which feed answer lands, and what shows", () => {
  type FeedState = Landed<readonly TrainerNote[]>;
  const feedAnswer = (state: FeedState | null, auth: Auth, read: number, body: unknown) => land(state, auth, read, body, parseFeedNotes);
  const signedIn = (): Auth => ({ kind: "signed-in" });
  const bodies = { first: feed(raw({ id: "1", body: "First." })), second: feed(raw({ id: "2", body: "Second." })) };
  const shown = (state: FeedState | null, auth: Auth) => (shownFor(state, auth) ?? []).map((n) => n.body);

  test("a read that fails keeps the notes on screen", () => {
    const auth = signedIn();
    const state = feedAnswer(feedAnswer(null, auth, 1, bodies.first), auth, 2, null);
    expect(shown(state, auth)).toEqual(["First."]);
  });

  test("an answer to an older read is dropped once a newer one landed", () => {
    const auth = signedIn();
    const state = feedAnswer(feedAnswer(null, auth, 2, bodies.second), auth, 1, bodies.first);
    expect(shown(state, auth)).toEqual(["Second."]);
  });

  test("an older read's answer still lands when the newer read failed", () => {
    const auth = signedIn();
    const state = feedAnswer(feedAnswer(null, auth, 2, null), auth, 1, bodies.first);
    expect(shown(state, auth)).toEqual(["First."]);
  });

  test("notes read under an earlier sign-in never show for a new one, even when its read fails", () => {
    const before = signedIn();
    const after = signedIn();
    const state = feedAnswer(feedAnswer(null, before, 3, bodies.first), after, 1, null);
    expect(shown(state, after)).toEqual([]);
    expect(shown(feedAnswer(state, after, 1, bodies.second), after)).toEqual(["Second."]);
  });
});

/** An open question as the feed lists it (server/trainer.ts QUESTION): a plan-approval question with its proposal. */
const question = (over: Record<string, unknown> = {}, proposal: Record<string, unknown> = {}) => ({
  id: "6f1c2a9e-0000-4000-8000-0000000000a1",
  kind: "plan-approval",
  proposalId: "6f1c2a9e-0000-4000-8000-0000000000b1",
  proposal: {
    id: "6f1c2a9e-0000-4000-8000-0000000000b1",
    author: "trainer",
    status: "proposed",
    reason: "Three sessions held for four weeks.",
    basedOn: null,
    effectiveWeek: "2026-01-11",
    trainingDays: [0, 2, 4],
    slotsPerWeek: 3,
    plan: { sessions: [] },
    createdAt: "2026-01-04T12:00:00.000Z",
    ...proposal,
  },
  body: "Switch to the new plan from next week?",
  options: ["accept", "reject"],
  context: null,
  createdAt: "2026-01-04T12:00:00.000Z",
  answers: [],
  ...over,
});

const withQuestions = (...openQuestions: unknown[]) => ({ activePlan: null, pendingProposals: [], notes: [], openQuestions });

describe("parsePlanApprovals", () => {
  test("keeps an unanswered plan-approval question with what its proposal sets", () => {
    expect(parsePlanApprovals(withQuestions(question()))).toEqual([
      {
        questionId: "6f1c2a9e-0000-4000-8000-0000000000a1",
        body: "Switch to the new plan from next week?",
        reason: "Three sessions held for four weeks.",
        effectiveWeek: calendarDate("2026-01-11"),
        trainingDays: [0, 2, 4],
        slotsPerWeek: 3,
      },
    ]);
  });

  test("a proposal with no effective week or reason keeps the question, with those left out", () => {
    const [approval] = parsePlanApprovals(withQuestions(question({}, { effectiveWeek: null, reason: "" })));
    expect(approval).toMatchObject({ effectiveWeek: null, reason: null });
  });

  test("an answered question is dropped", () => {
    const answered = question({ answers: [{ id: "x", body: "accept", createdAt: "2026-01-04T13:00:00.000Z" }] });
    expect(parsePlanApprovals(withQuestions(answered))).toEqual([]);
  });

  test("an ordinary question is dropped", () => {
    expect(parsePlanApprovals(withQuestions(question({ kind: "question", proposalId: null, proposal: null })))).toEqual([]);
  });

  test("malformed entries are dropped and the rest kept", () => {
    const malformed = [
      null,
      "question",
      question({ id: "" }),
      question({ body: "  " }),
      question({ answers: undefined }),
      question({ proposal: null }),
      question({}, { effectiveWeek: "next week" }),
      question({}, { trainingDays: [] }),
      question({}, { trainingDays: [0, 7] }),
      question({}, { slotsPerWeek: "3" }),
      question({}, { slotsPerWeek: 0 }),
    ];
    expect(parsePlanApprovals(withQuestions(...malformed, question())).map((a) => a.questionId)).toEqual(["6f1c2a9e-0000-4000-8000-0000000000a1"]);
  });

  test("a feed without openQuestions has none", () => {
    expect(parsePlanApprovals({ notes: [] })).toEqual([]);
    expect(parsePlanApprovals(null)).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { run } from "../../scripts/trainer.ts";
import type { Db } from "../../server/db.ts";
import { pgliteDb } from "../db/harness.ts";
import { fixturePlan } from "../fixtures/plan.ts";
import { softAuthenticator } from "./authenticator.ts";
import { provisioned, register } from "./harness.ts";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UNKNOWN = "00000000-0000-4000-8000-00000000abcd";

const signedIn = async () => {
  const server = await provisioned();
  const tab = server.browser();
  await register(tab, softAuthenticator());
  return { ...server, tab, trainer: pgliteDb(server.pg, "bend_trainer") };
};

const one = async (db: Db, text: string, params: readonly unknown[] = []): Promise<string> => String((await db.query(text, params))[0]!.id);

/** A trainer proposal. The database dates the trainer's rows itself, so only the owner's keep `createdAt`. */
const propose = (db: Db, { plan = fixturePlan, createdAt }: { plan?: object; createdAt?: string } = {}) =>
  one(
    db,
    "insert into plan_revisions (author, status, reason, plan, training_days, created_at) values ('trainer', 'proposed', 'Synthetic proposal', $1::jsonb, '{0,2,4}', coalesce($2::timestamptz, now())) returning id::text as id",
    [JSON.stringify(plan), createdAt ?? null],
  );

const ask = (trainer: Db, proposal: string | null = null) =>
  proposal === null
    ? one(trainer, `insert into trainer_questions (body, options, context) values ('Sleep ok?', '["yes", "no"]', 'Synthetic context') returning id::text as id`)
    : one(trainer, `insert into trainer_questions (body, options, proposal_id) values ('Adopt it?', '["accept", "reject"]', $1) returning id::text as id`, [proposal]);

const activate = (trainer: Db, proposal: string, createdAt?: string) =>
  trainer.query(
    `insert into plan_revisions (author, status, reason, plan, based_on, effective_week, week_starts_on, training_days, slots_per_week, created_at)
     select 'trainer', 'active', reason, plan, id, effective_week, week_starts_on, training_days, slots_per_week, coalesce($2::timestamptz, now())
     from plan_revisions where id = $1`,
    [proposal, createdAt ?? null],
  );

const answers = async (pg: PGlite) => (await pg.query("select question_id::text as question, body from trainer_answers order by created_at")).rows;

describe("sign-in", () => {
  test("the feed and answers need a signed-in session, and nothing is stored", async () => {
    const { browser, pg } = await provisioned();
    const question = await ask(pgliteDb(pg, "bend_trainer"));
    const tab = browser();
    expect(await tab.get("/api/trainer/feed")).toMatchObject({ status: 401, body: { error: "not signed in" } });
    expect(await tab.post("/api/trainer/answers", { questionId: question, body: "yes" })).toMatchObject({ status: 401 });
    expect(await answers(pg)).toEqual([]);
  });
});

describe("GET /api/trainer/feed", () => {
  test("is empty on an empty database", async () => {
    const { tab } = await signedIn();
    expect(await tab.get("/api/trainer/feed")).toMatchObject({ status: 200, body: { activePlan: null, pendingProposals: [], notes: [], openQuestions: [] } });
  });

  test("shows the active plan, the proposals made since, the latest 20 notes newest first and the open questions", async () => {
    const { tab, pg, trainer } = await signedIn();
    const owner = pgliteDb(pg);
    const active = await one(
      owner,
      `insert into plan_revisions (author, status, reason, plan, training_days, slots_per_week, effective_week, created_at)
       values ('app', 'active', 'Synthetic start', $1::jsonb, '{0,2,4}', 3, '2026-11-01', '2026-11-01T00:00:00Z') returning id::text as id`,
      [JSON.stringify(fixturePlan)],
    );
    await propose(owner, { createdAt: "2026-10-01T00:00:00Z" });
    const pending = await propose(trainer);
    const [session] = await owner.query(
      "insert into sessions (source_ref, date, label, source) values ('sheet-1', '2026-11-02', 'M', 'import_xlsx') returning id::text as id",
    );
    for (let i = 0; i < 21; i++) {
      await owner.query("insert into session_notes (author, kind, session_id, body, created_at) values ('trainer', 'review', $1, $2, $3)", [
        session!.id,
        `Synthetic note ${i}`,
        `2026-11-03T00:${String(i).padStart(2, "0")}:00Z`,
      ]);
    }
    const open = await ask(trainer);
    await owner.query("insert into trainer_answers (question_id, body) values ($1, 'yes')", [await ask(trainer)]);

    const { status, body } = await tab.get("/api/trainer/feed");
    expect(status).toBe(200);
    expect(body.activePlan).toEqual({
      id: active,
      author: "app",
      status: "active",
      reason: "Synthetic start",
      basedOn: null,
      effectiveWeek: "2026-11-01",
      trainingDays: [0, 2, 4],
      slotsPerWeek: 3,
      plan: fixturePlan,
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    expect(body.pendingProposals).toEqual([
      {
        id: pending,
        author: "trainer",
        status: "proposed",
        reason: "Synthetic proposal",
        basedOn: null,
        effectiveWeek: null,
        trainingDays: [0, 2, 4],
        slotsPerWeek: 3,
        plan: fixturePlan,
        createdAt: expect.stringMatching(ISO),
        questionId: null,
        verdict: null,
      },
    ]);
    expect(body.notes.map((n: { body: string }) => n.body)).toEqual(Array.from({ length: 20 }, (_, i) => `Synthetic note ${20 - i}`));
    expect(body.notes[0]).toEqual({
      id: expect.any(String),
      author: "trainer",
      kind: "review",
      sessionId: session!.id,
      letter: null,
      weekStart: null,
      body: "Synthetic note 20",
      revisionId: null,
      createdAt: "2026-11-03T00:20:00.000Z",
    });
    expect(body.openQuestions).toEqual([
      {
        id: open,
        kind: "question",
        proposalId: null,
        proposal: null,
        body: "Sleep ok?",
        options: ["yes", "no"],
        context: "Synthetic context",
        createdAt: expect.stringMatching(ISO),
        answers: [],
      },
    ]);
  });
});

describe("POST /api/trainer/answers", () => {
  test("stores the trimmed answer and replies with its id; the question is no longer open", async () => {
    const { tab, pg, trainer } = await signedIn();
    const question = await ask(trainer);
    const reply = await tab.post("/api/trainer/answers", { questionId: question, body: "  slept badly  " });
    expect(reply).toMatchObject({ status: 200, body: { id: expect.any(String), questionId: question, createdAt: expect.stringMatching(ISO) } });
    expect(await answers(pg)).toEqual([{ question, body: "slept badly" }]);
    expect((await tab.get("/api/trainer/feed")).body.openQuestions).toEqual([]);
  });

  test("a 2000-character answer is stored", async () => {
    const { tab, trainer } = await signedIn();
    expect((await tab.post("/api/trainer/answers", { questionId: await ask(trainer), body: "x".repeat(2000) })).status).toBe(200);
  });

  test.each([
    ["a body that is not JSON", () => "{"],
    ["a list", () => []],
    ["an unknown key", (q: string) => ({ questionId: q, body: "yes", extra: 1 })],
    ["no body", (q: string) => ({ questionId: q })],
    ["a blank body", (q: string) => ({ questionId: q, body: "   " })],
    ["a body that is not a string", (q: string) => ({ questionId: q, body: 5 })],
    ["a body over 2000 characters", (q: string) => ({ questionId: q, body: "x".repeat(2001) })],
    ["a NUL character", (q: string) => ({ questionId: q, body: "a\u0000b" })],
    ["a lone surrogate", (q: string) => ({ questionId: q, body: "a\ud800b" })],
    ["a questionId that is not a UUID", () => ({ questionId: "q1", body: "yes" })],
  ])("%s is a 400 and stores nothing", async (_, request) => {
    const { tab, pg, trainer } = await signedIn();
    const reply = await tab.post("/api/trainer/answers", request(await ask(trainer)));
    expect(reply).toMatchObject({ status: 400, body: { error: expect.any(String) } });
    expect(await answers(pg)).toEqual([]);
  });

  test("an unknown question is a 404", async () => {
    const { tab, pg } = await signedIn();
    expect(await tab.post("/api/trainer/answers", { questionId: UNKNOWN, body: "yes" })).toMatchObject({ status: 404, body: { error: "no such question" } });
    expect(await answers(pg)).toEqual([]);
  });

  test("a plan-approval question takes only accept or reject", async () => {
    const { tab, pg, trainer } = await signedIn();
    const question = await ask(trainer, await propose(trainer));
    expect(await tab.post("/api/trainer/answers", { questionId: question, body: "yes" })).toMatchObject({ status: 400 });
    expect(await tab.post("/api/trainer/answers", { questionId: question, body: "Accept" })).toMatchObject({ status: 400 });
    expect(await tab.post("/api/trainer/answers", { questionId: question, body: " accept " })).toMatchObject({ status: 200 });
    expect(await answers(pg)).toEqual([{ question, body: "accept" }]);
  });

  test.each([
    ["another origin", { origin: "https://evil.test" }, 403],
    ["a form content type", { "content-type": "application/x-www-form-urlencoded" }, 415],
  ])("from %s it is refused even when signed in, and stores nothing", async (_, headers, status) => {
    const { tab, pg, trainer } = await signedIn();
    expect(await tab.post("/api/trainer/answers", { questionId: await ask(trainer), body: "yes" }, headers)).toMatchObject({ status });
    expect(await answers(pg)).toEqual([]);
  });
});

describe("approving a proposal", () => {
  test("a rejected proposal leaves the pending proposals", async () => {
    const { tab, trainer } = await signedIn();
    const question = await ask(trainer, await propose(trainer));
    const before = (await tab.get("/api/trainer/feed")).body;
    expect(before.openQuestions).toMatchObject([{ id: question, kind: "plan-approval" }]);
    expect(before.pendingProposals).toHaveLength(1);
    expect((await tab.post("/api/trainer/answers", { questionId: question, body: "reject" })).status).toBe(200);
    expect((await tab.get("/api/trainer/feed")).body).toMatchObject({ pendingProposals: [], openQuestions: [] });
  });

  test("an accepted proposal stays pending until the trainer activates it, and then it is the active plan", async () => {
    const { tab, trainer } = await signedIn();
    const proposal = await propose(trainer);
    const question = await ask(trainer, proposal);
    expect((await tab.get("/api/trainer/feed")).body.openQuestions).toMatchObject([
      { id: question, kind: "plan-approval", proposalId: proposal, options: ["accept", "reject"] },
    ]);
    expect((await tab.post("/api/trainer/answers", { questionId: question, body: "accept" })).status).toBe(200);
    expect((await tab.get("/api/trainer/feed")).body).toMatchObject({ activePlan: null, pendingProposals: [{ id: proposal }], openQuestions: [] });
    await activate(trainer, proposal);
    expect((await tab.get("/api/trainer/feed")).body).toMatchObject({
      activePlan: { author: "trainer", status: "active", basedOn: proposal, plan: fixturePlan },
      pendingProposals: [],
    });
  });

  test("an accepted proposal carries its question and verdict, so a fresh client can withdraw the acceptance", async () => {
    const { tab, trainer, browser } = await signedIn();
    const proposal = await propose(trainer);
    const question = await ask(trainer, proposal);
    expect((await tab.post("/api/trainer/answers", { questionId: question, body: "accept" })).status).toBe(200);
    // A second tab shares the sign-in but never saw the question: the feed alone must name it.
    const fresh = browser();
    for (const [name, value] of tab.jar) fresh.jar.set(name, value);
    const { pendingProposals, openQuestions } = (await fresh.get("/api/trainer/feed")).body;
    expect(openQuestions).toEqual([]);
    expect(pendingProposals).toMatchObject([{ id: proposal, questionId: question, verdict: "accept" }]);
    expect((await fresh.post("/api/trainer/answers", { questionId: pendingProposals[0].questionId, body: "reject" })).status).toBe(200);
    expect((await fresh.get("/api/trainer/feed")).body.pendingProposals).toEqual([]);
  });

  test("a question about a proposal that is no longer pending still shows that proposal", async () => {
    const { tab, trainer } = await signedIn();
    const firstPlan = { ...fixturePlan, minSessionsPerWeek: 2 };
    const first = await propose(trainer, { plan: firstPlan });
    const firstQuestion = await ask(trainer, first);
    const second = await propose(trainer);
    const secondQuestion = await ask(trainer, second);
    expect((await tab.post("/api/trainer/answers", { questionId: secondQuestion, body: "accept" })).status).toBe(200);
    await activate(trainer, second);

    const { body } = await tab.get("/api/trainer/feed");
    expect(body.pendingProposals).toEqual([]);
    expect(body.openQuestions).toEqual([
      {
        id: firstQuestion,
        kind: "plan-approval",
        proposalId: first,
        proposal: {
          id: first,
          author: "trainer",
          status: "proposed",
          reason: "Synthetic proposal",
          basedOn: null,
          effectiveWeek: null,
          trainingDays: [0, 2, 4],
          slotsPerWeek: 3,
          plan: firstPlan,
          createdAt: expect.stringMatching(ISO),
        },
        body: "Adopt it?",
        options: ["accept", "reject"],
        context: null,
        createdAt: expect.stringMatching(ISO),
        answers: [],
      },
    ]);
  });

  test("a proposal an active row is based on is not pending, even when that row is dated before it", async () => {
    const { tab, pg, trainer } = await signedIn();
    const proposal = await propose(trainer);
    await pgliteDb(pg).query(
      "insert into plan_revisions (author, status, reason, plan, based_on, created_at) select 'snir', 'active', reason, plan, id, '2026-01-01T00:00:00Z' from plan_revisions where id = $1",
      [proposal],
    );
    expect((await tab.get("/api/trainer/feed")).body).toMatchObject({ activePlan: { basedOn: proposal }, pendingProposals: [] });
  });

  test("a trainer activation dated far in the future does not outlast a later plan from the owner", async () => {
    const { tab, pg, trainer } = await signedIn();
    const proposal = await propose(trainer);
    const question = await ask(trainer, proposal);
    expect((await tab.post("/api/trainer/answers", { questionId: question, body: "accept" })).status).toBe(200);
    await activate(trainer, proposal, "2100-01-01T00:00:00Z");
    // PGlite's now() counts milliseconds, so the owner's row must come in a later one.
    await Bun.sleep(5);
    const later = await one(
      pgliteDb(pg),
      "insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic by hand', '{}') returning id::text as id",
    );
    expect((await tab.get("/api/trainer/feed")).body.activePlan).toMatchObject({ id: later, author: "snir" });
  });
});

// The app's Trainer notes card (slice 4) reads feed.notes[] and shows a note before a workout when its letter is that
// workout's, or when it is a "week" note whose weekStart is this week's Sunday. It drops a note with no "letter" key, a
// letter other than A, B, C or null, or a weekStart that is not YYYY-MM-DD or null. This is that shape, written out.
describe("feed notes, as the app reads them", () => {
  const cli = (pg: PGlite, args: string[], body: string) =>
    run(
      args,
      { stdin: async () => JSON.stringify({ body }), readFile: () => Promise.reject(new Error("no files")) },
      {
        env: { BEND_TRAINER_DATABASE_URL: "postgres://bend_trainer@db.invalid/bend" },
        db: () => pgliteDb(pg, "bend_trainer"),
        now: () => new Date(),
      },
    );

  test("a session's note carries its letter, a --letter note its letter, a --week note its Sunday", async () => {
    const { tab, pg } = await signedIn();
    const owner = pgliteDb(pg);
    const [row] = await owner.query(`
      with s as (insert into sessions (client_key, date, label, letter, source) values ('feed-key-b', '2026-12-02', 'B', 'B', 'sync') returning id),
      x as (insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir) select id, 1, 'squat', 'squat', 1, 80, 8, 2 from s)
      select id::text as id from s`);
    const session = String(row!.id);
    for (const [args, body] of [
      [["note", "--session", session], "On the session"],
      [["note", "--letter", "A"], "Before the next A"],
      [["note", "--week", "2026-12-06"], "This week"],
    ] as const) {
      expect((await cli(pg, [...args], body)).code).toBe(0);
    }
    // Written before the CLI copied a session's letter: the feed still gives it.
    await owner.query("insert into session_notes (author, kind, session_id, body) values ('trainer', 'review', $1, 'Older note')", [session]);

    const { status, body } = await tab.get("/api/trainer/feed");
    expect(status).toBe(200);
    const note = (kind: string, letter: string | null, weekStart: string | null, text: string, sessionId: string | null) => ({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      author: "trainer",
      kind,
      sessionId,
      letter,
      weekStart,
      body: text,
      revisionId: null,
      createdAt: expect.stringMatching(ISO),
    });
    expect([...body.notes].sort((a: { body: string }, b: { body: string }) => a.body.localeCompare(b.body))).toEqual([
      note("pre", "A", null, "Before the next A", null),
      note("review", "B", null, "Older note", session),
      note("review", "B", null, "On the session", session),
      note("week", null, "2026-12-06", "This week", null),
    ]);
  });
});

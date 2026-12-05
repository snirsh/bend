import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { run, trainer } from "../../scripts/routine.ts";
import { run as runTrainer, type Deps, type Io } from "../../scripts/trainer.ts";
import type { Db } from "../../server/db.ts";
import { migratedPglite, pgliteDb } from "../db/harness.ts";
import { fixturePlan } from "../fixtures/plan.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SECRET = "synthetic-secret-pw";
const URL_AS_TRAINER = `postgres://bend_trainer:${SECRET}@db.invalid/bend`;
// Asia/Jerusalem is UTC+2 in December.
const THURSDAY = new Date("2026-12-03T08:00:00Z");
const FRIDAY = new Date("2026-12-04T08:00:00Z");
const SATURDAY_EVENING = new Date("2026-12-05T16:00:00Z");

const io = (input?: unknown): Io => ({
  stdin: async () => (typeof input === "string" ? input : JSON.stringify(input)),
  readFile: (path) => Promise.reject(new Error(`ENOENT: ${path}`)),
});

type Statement = { readonly kind: "query" | "snapshot"; readonly text: string };

const recording = (pg: PGlite, now: Date, failing?: number) => {
  const statements: Statement[] = [];
  const db = pgliteDb(pg, "bend_trainer");
  const deps: Deps = {
    env: { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER },
    db: () => ({
      query: async (text, params) => {
        statements.push({ kind: "query", text });
        if (statements.filter((s) => s.kind === "query").length === failing) throw Object.assign(new Error("synthetic outage"), { code: "57P01" });
        return db.query(text, params);
      },
      readOnlySnapshot: (queries) => {
        statements.push(...queries.map((q) => ({ kind: "snapshot" as const, text: q.text })));
        return db.readOnlySnapshot(queries);
      },
    }),
    now: () => now,
  };
  return { deps, statements, writes: () => statements.filter((s) => s.kind === "query") };
};

const untouchable = (env: Deps["env"] = { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER }) => {
  const opened: string[] = [];
  const fail = (): never => {
    throw new Error("the database was touched");
  };
  const deps: Deps = { env, db: (url): Db => (opened.push(url), { query: fail, readOnlySnapshot: fail }), now: () => FRIDAY };
  return { deps, opened };
};

const logged = async (app: Db, date: string, letter: string): Promise<string> => {
  const [row] = await app.query(
    `with s as (
       insert into sessions (client_key, date, label, letter, source) values ($1, $2, $3, $3, 'sync') returning id
     ), x as (
       insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
       select id, 1, 'synthetic-press', 'synthetic-press', 1, 31.5, 9, 2 from s
     )
     select id::text as id from s`,
    [`synthetic-key-${date}`, date, letter],
  );
  return String(row!.id);
};

const seeded = async () => {
  const pg = await migratedPglite();
  await pg.exec("insert into plan_revisions (author, status, reason, plan) values ('app', 'active', 'Synthetic start', '{}')");
  const app = pgliteDb(pg, "bend_app");
  const sessions = { sunday: await logged(app, "2026-11-29", "A"), tuesday: await logged(app, "2026-12-01", "B") };
  await app.query("insert into checkins (date, sleep_hours, bodyweight_kg) values ('2026-11-29', 6.5, 70.2), ('2026-12-01', null, 70.4)");
  return { pg, sessions };
};

const proposal = (fields: Record<string, unknown> = {}) => ({
  rationale: "Synthetic rationale: keep the three days.",
  plan: JSON.parse(JSON.stringify(fixturePlan)),
  trainingDays: [0, 1, 2, 3, 4],
  slotsPerWeek: 3,
  ...fields,
});

const ROW = { table: "session_notes", id: expect.any(String), createdAt: expect.any(String) };

let shared: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => {
  shared = await seeded();
});
afterAll(() => shared.pg.close());

const FIRST_WRITE_FAILS = 1;
const onShared = (now: Date) => recording(shared.pg, now, FIRST_WRITE_FAILS);

describe("refusals", () => {
  const APP_URL = `postgres://bend_app:${SECRET}@db.invalid/bend`;
  test.each([
    ["no BEND_TRAINER_DATABASE_URL", ["due"], {}, /^Set BEND_TRAINER_DATABASE_URL/],
    ["a bend_app URL", ["due"], { BEND_TRAINER_DATABASE_URL: APP_URL }, /connects as "bend_app", not bend_trainer\. The routine runs only as bend_trainer\.$/],
    ["BUN_CONFIG_VERBOSE_FETCH set", ["due"], { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER, BUN_CONFIG_VERBOSE_FETCH: "curl" }, /^Unset BUN_CONFIG_VERBOSE_FETCH/],
    [
      "--allow-role-mismatch, which the routine does not take",
      ["due", "--allow-role-mismatch"],
      { BEND_TRAINER_DATABASE_URL: APP_URL },
      /Unknown option '--allow-role-mismatch'/,
    ],
    ["an unknown command", ["promote"], undefined, /^usage: bun scripts\/routine\.ts <due \| session \| weekly \| nudge \| gaps \| fact> \[flags\]$/],
    ["no command", [], undefined, /^usage: /],
    ["a plan activation", ["activate-plan", "--proposal", "00000000-0000-4000-8000-000000000001"], undefined, /^usage: /],
    ["--dry-run on due", ["due", "--dry-run"], undefined, /Unknown option '--dry-run'/],
    ["an unknown time zone", ["due", "--tz", "Synthetic/Nowhere"], undefined, /^--tz: must be an IANA time zone such as Asia\/Jerusalem, got "Synthetic\/Nowhere"$/],
    ["a --file that cannot be read", ["weekly", "--file", "missing.json"], undefined, /^cannot read missing\.json$/],
  ])("%s exits 2 before any connection", async (_, argv, env, error) => {
    const { deps, opened } = untouchable(env);
    expect(await run(argv, io(), deps)).toEqual({ code: 2, output: { error: expect.stringMatching(error) } });
    expect(opened).toEqual([]);
  });
});

describe("due", () => {
  test("lists the session reviews, the weekly plan and a question, and only reads", async () => {
    const { deps, statements, writes } = onShared(SATURDAY_EVENING);
    const result = await run(["due"], io(), deps);
    expect(result.code).toBe(0);
    const output = result.output as { orders: { duty: string; session?: { id: string }; week?: string; command: string }[] };
    expect(output).toMatchObject({ now: "2026-12-05T16:00:00.000Z", timeZone: "Asia/Jerusalem", today: "2026-12-05" });
    expect(output.orders.map((o) => [o.duty, o.session?.id ?? o.week ?? null])).toEqual([
      ["session", shared.sessions.sunday],
      ["session", shared.sessions.tuesday],
      ["weekly", "2026-12-06"],
      ["ask", null],
    ]);
    expect(writes()).toEqual([]);
    expect(statements.length).toBeGreaterThan(0);
  });

  test("with --tz it reads the clock there, and each order's command carries the zone", async () => {
    const { deps } = onShared(SATURDAY_EVENING);
    const result = await run(["due", "--tz", "UTC"], io(), deps);
    const output = result.output as { timeZone: string; orders: { duty: string; command: string }[] };
    expect(output.orders.map((o) => o.duty)).toEqual(["session", "session", "ask"]);
    expect(output.orders.every((o) => o.command.endsWith(" --tz UTC"))).toBe(true);
  });
});

describe("session", () => {
  const words = { review: "Synthetic review: steady reps.", next: "Synthetic focus: slow lowering." };

  test("a dry run checks both writes and writes nothing", async () => {
    const { deps, writes } = onShared(FRIDAY);
    expect(await run(["session", "--session", shared.sessions.tuesday, "--dry-run"], io(words), deps)).toEqual({
      code: 0,
      output: {
        dryRun: true,
        writes: [
          { dryRun: true, table: "session_notes", row: { author: "trainer", kind: "review", session_id: shared.sessions.tuesday, body: words.review } },
          { dryRun: true, table: "session_notes", row: { author: "trainer", kind: "pre", letter: "C", body: words.next } },
        ],
      },
    });
    expect(writes()).toEqual([]);
  });

  test.each([
    ["a review over 500 characters", { ...words, review: "x".repeat(501) }, /^review: must be at most 500 characters, got 501$/],
    ["a banned phrase", { ...words, next: "Time to catch up on Monday." }, /^next: must not say "catch up"$/],
    ["an unknown key", { ...words, mood: "fine" }, /^mood: unknown key$/],
    ["no next note", { review: words.review }, /^next: missing$/],
    ["a blank review", { ...words, review: "  " }, /^review: must be a non-empty string/],
  ])("%s exits 2 and writes nothing", async (_, input, error) => {
    const { deps, writes } = onShared(FRIDAY);
    expect(await run(["session", "--session", shared.sessions.sunday], io(input), deps)).toEqual({ code: 2, output: { error: expect.stringMatching(error) } });
    expect(writes()).toEqual([]);
  });

  test("a session that is not due exits 2 and writes nothing", async () => {
    const { deps, writes } = onShared(new Date("2026-12-12T08:00:00Z"));
    expect(await run(["session", "--session", shared.sessions.sunday], io(words), deps)).toEqual({
      code: 2,
      output: { error: `not due: session ${shared.sessions.sunday} is not an app session of the last 7 days` },
    });
    expect(writes()).toEqual([]);
  });

  test("writes the review, then the note for the next workout; a second run is refused", async () => {
    const { pg, sessions } = await seeded();
    const { deps } = recording(pg, FRIDAY);
    const first = await run(["session", "--session", sessions.tuesday], io({ ...words, review: `  ${words.review}\n` }), deps);
    const second = await run(["session", "--session", sessions.tuesday], io(words), deps);
    const written = (first.output as { written: { id: string }[] }).written;
    const notes = [];
    for (const { id } of written)
      notes.push((await pg.query("select author, kind, session_id::text as session, letter, body from session_notes where id = $1", [id])).rows[0]);
    await pg.close();
    expect(first).toEqual({ code: 0, output: { written: [ROW, ROW], skipped: [] } });
    expect(notes).toEqual([
      { author: "trainer", kind: "review", session: sessions.tuesday, letter: "B", body: words.review },
      { author: "trainer", kind: "pre", session: null, letter: "C", body: words.next },
    ]);
    expect(second).toEqual({ code: 2, output: { error: `not due: session ${sessions.tuesday} is already reviewed` } });
  });

  test("with two reviews waiting for their next notes, the earlier one waits until the later one has its own", async () => {
    const { pg, sessions } = await seeded();
    for (const id of [sessions.sunday, sessions.tuesday]) await run(["session", "--session", id], io(words), recording(pg, FRIDAY, 2).deps);
    const { deps } = recording(pg, FRIDAY);
    const earlierFirst = await run(["session", "--session", sessions.sunday], io({ next: words.next }), deps);
    const later = await run(["session", "--session", sessions.tuesday], io({ next: words.next }), deps);
    const earlier = await run(["session", "--session", sessions.sunday], io({ next: words.next }), deps);
    const due = (await run(["due"], io(), deps)).output as { orders: { duty: string }[] };
    await pg.close();
    expect(earlierFirst).toEqual({ code: 2, output: { error: `not due: session ${sessions.sunday} gets its next note after session ${sessions.tuesday} gets its own` } });
    expect(later).toEqual({ code: 0, output: { written: [ROW], skipped: ["review"] } });
    expect(earlier).toEqual({ code: 0, output: { written: [ROW], skipped: ["review"] } });
    expect(due.orders.filter((o) => o.duty === "session")).toEqual([]);
  });

  test("a trainer review of a spreadsheet session does not hold back an app session's next note", async () => {
    const { pg, sessions } = await seeded();
    const [sheet] = (
      await pg.query<{ id: string }>(
        "insert into sessions (source_ref, date, label, source) values ('synthetic-sheet', '2026-12-02', 'Sheet', 'import_xlsx') returning id::text as id",
      )
    ).rows;
    await run(["session", "--session", sessions.tuesday], io(words), recording(pg, FRIDAY, 2).deps);
    const sheetReview = await runTrainer(["note", "--session", sheet!.id], io({ body: "Synthetic sheet review." }), recording(pg, FRIDAY).deps);
    const next = await run(["session", "--session", sessions.tuesday], io({ next: words.next }), recording(pg, FRIDAY).deps);
    await pg.close();
    expect(sheetReview.code).toBe(0);
    expect(next).toEqual({ code: 0, output: { written: [ROW], skipped: ["review"] } });
  });

  test("takes a session id in capitals", async () => {
    const { pg, sessions } = await seeded();
    const result = await run(["session", "--session", sessions.tuesday.toUpperCase()], io(words), recording(pg, FRIDAY).deps);
    await pg.close();
    expect(result).toEqual({ code: 0, output: { written: [ROW, ROW], skipped: [] } });
  });

  test("a write that fails after the review keeps it, and the rerun writes only the next note", async () => {
    const { pg, sessions } = await seeded();
    const broken = await run(["session", "--session", sessions.sunday], io(words), recording(pg, FRIDAY, 2).deps);
    const rerun = await run(["session", "--session", sessions.sunday], io({ next: words.next }), recording(pg, FRIDAY).deps);
    const kinds = (await pg.query("select kind from session_notes order by created_at, id")).rows;
    await pg.close();
    expect(broken).toEqual({ code: 1, output: { written: [ROW], failed: { error: "synthetic outage", code: "57P01" } } });
    expect(rerun).toEqual({ code: 0, output: { written: [ROW], skipped: ["review"] } });
    expect(kinds).toEqual([{ kind: "review" }, { kind: "pre" }]);
  });
});

describe("weekly", () => {
  const words = { note: "Synthetic week: two sessions, steady sleep.", proposal: proposal() };

  test.each([
    [
      "an effective week other than the one due",
      { ...words, proposal: proposal({ effectiveWeek: "2026-12-13" }) },
      /^proposal\.effectiveWeek: must be 2026-12-06 or left out/,
    ],
    ["a proposal trainer.ts refuses", { ...words, proposal: proposal({ trainingDays: [0, 5] }) }, /^proposal: trainingDays\[1\]: must be an integer from 0 to 4, got 5$/],
    ["a banned phrase in the rationale", { ...words, proposal: proposal({ rationale: "Add extra volume." }) }, /^proposal\.rationale: must not say "extra volume"$/],
    [
      "a banned phrase in an exercise name",
      { ...words, proposal: proposal({ plan: { ...fixturePlan, catalog: fixturePlan.catalog.map((e, i) => (i === 0 ? { ...e, name: "Catch-up press" } : e)) } }) },
      /^proposal\.plan\.catalog\[0\]\.name: must not say "Catch-up"$/,
    ],
    ["a week note over 800 characters", { ...words, note: "x".repeat(801) }, /^note: must be at most 800 characters, got 801$/],
    ["no proposal", { note: words.note }, /^proposal: missing$/],
  ])("%s exits 2 and writes nothing", async (_, input, error) => {
    const { deps, writes } = onShared(SATURDAY_EVENING);
    expect(await run(["weekly"], io(input), deps)).toEqual({ code: 2, output: { error: expect.stringMatching(error) } });
    expect(writes()).toEqual([]);
  });

  test("a question that fails after the note and proposal went in is all the rerun writes, naming that proposal", async () => {
    const { pg } = await seeded();
    const broken = await run(["weekly"], io(words), recording(pg, SATURDAY_EVENING, 3).deps);
    const rerun = await run(["weekly"], io({}), recording(pg, SATURDAY_EVENING).deps);
    const questions = (await pg.query("select proposal_id::text as proposal, context from trainer_questions")).rows;
    await pg.close();
    const [, proposed] = (broken.output as { written: { id: string }[] }).written;
    expect(broken).toEqual({
      code: 1,
      output: { written: [ROW, { ...ROW, table: "plan_revisions" }], failed: { error: "synthetic outage", code: "57P01" } },
    });
    expect(rerun).toEqual({ code: 0, output: { written: [{ ...ROW, table: "trainer_questions" }], skipped: ["note", "proposal"] } });
    expect(questions).toEqual([{ proposal: proposed!.id, context: words.proposal.rationale }]);
  });

  /** A database with a trainer proposal for the week of 2026-12-06 made through scripts/trainer.ts, with no question. */
  const proposedOutside = async (rationale: string) => {
    const seed = await seeded();
    const made = await runTrainer(["propose-plan"], io(proposal({ rationale, effectiveWeek: "2026-12-06" })), recording(seed.pg, SATURDAY_EVENING).deps);
    expect(made.code).toBe(0);
    return seed;
  };

  test("a proposal that is not needed is still checked, and a bad one writes nothing", async () => {
    const { pg } = await proposedOutside("Synthetic rationale.");
    const { deps, writes } = recording(pg, SATURDAY_EVENING);
    const result = await run(["weekly"], io({ note: words.note, proposal: { rationale: "Synthetic.", status: "active", plan: 5 } }), deps);
    await pg.close();
    expect(result).toEqual({ code: 2, output: { error: expect.stringMatching(/^proposal: /) } });
    expect(writes()).toEqual([]);
  });

  test("a stored proposal whose reason holds a banned word gets no question: the week needs a new proposal", async () => {
    const { pg } = await proposedOutside("You fell behind, so fewer days.");
    const noteOnly = await run(["weekly"], io({ note: words.note }), recording(pg, SATURDAY_EVENING).deps);
    const result = await run(["weekly"], io(words), recording(pg, SATURDAY_EVENING).deps);
    const questions = (await pg.query("select q.context, p.reason from trainer_questions q join plan_revisions p on p.id = q.proposal_id")).rows;
    await pg.close();
    expect(noteOnly).toEqual({ code: 2, output: { error: "proposal: missing" } });
    expect(result).toEqual({ code: 0, output: { written: [ROW, { ...ROW, table: "plan_revisions" }, { ...ROW, table: "trainer_questions" }], skipped: [] } });
    expect(questions).toEqual([{ context: words.proposal.rationale, reason: words.proposal.rationale }]);
  });

  test("outside the window it is not due", async () => {
    const { deps, writes } = onShared(FRIDAY);
    expect(await run(["weekly"], io(words), deps)).toEqual({ code: 2, output: { error: expect.stringMatching(/^not due: /) } });
    expect(writes()).toEqual([]);
  });

  test("a dry run checks the question against a stand-in proposal and writes nothing", async () => {
    const { deps, writes } = onShared(SATURDAY_EVENING);
    const result = await run(["weekly", "--dry-run"], io(words), deps);
    expect(result).toMatchObject({
      code: 0,
      output: {
        dryRun: true,
        writes: [
          { table: "session_notes", row: { kind: "week", week_start: "2026-12-06", body: words.note } },
          { table: "plan_revisions", row: { author: "trainer", status: "proposed", effective_week: "2026-12-06" } },
          { table: "trainer_questions", row: { proposal_id: "00000000-0000-0000-0000-000000000000", options: ["accept", "reject"] } },
        ],
      },
    });
    expect(writes()).toEqual([]);
  });
});

describe("the coaching loop on a migrated database, as bend_trainer", () => {
  test("reviews, then the weekly note, proposal and question; never an active plan, and the gate still holds", async () => {
    const { pg, sessions } = await seeded();
    const { deps } = recording(pg, SATURDAY_EVENING);
    const reviews = [];
    for (const id of [sessions.sunday, sessions.tuesday])
      reviews.push(await run(["session", "--session", id], io({ review: "Synthetic review.", next: "Synthetic focus." }), deps));
    const weekly = await run(["weekly"], io({ note: "Synthetic week note.", proposal: proposal() }), deps);
    const after = await run(["due"], io(), deps);
    const again = await run(["weekly"], io({ note: "Synthetic week note.", proposal: proposal() }), deps);
    const [, proposed, asked] = (weekly.output as { written: { id: string }[] }).written;
    const activation = await runTrainer(["activate-plan", "--proposal", proposed!.id], io(), deps);
    const owner = pgliteDb(pg);
    const plans = await owner.query("select id::text, author, status, effective_week::text from plan_revisions where author = 'trainer'");
    const questions = await owner.query("select id::text, body, options, context, proposal_id::text from trainer_questions");
    const weekNotes = await owner.query("select author, body from session_notes where kind = 'week' and week_start = '2026-12-06'");
    await pg.close();

    expect(reviews.map((r) => r.code)).toEqual([0, 0]);
    expect(weekly).toEqual({
      code: 0,
      output: { written: [ROW, { ...ROW, table: "plan_revisions" }, { ...ROW, table: "trainer_questions" }], skipped: [] },
    });
    expect(plans).toEqual([{ id: proposed!.id, author: "trainer", status: "proposed", effective_week: "2026-12-06" }]);
    expect(questions).toEqual([
      {
        id: asked!.id,
        body: "Plan for the week of 2026-12-06: accept or reject?",
        options: ["accept", "reject"],
        context: "Synthetic rationale: keep the three days.",
        proposal_id: proposed!.id,
      },
    ]);
    expect(weekNotes).toEqual([{ author: "trainer", body: "Synthetic week note." }]);
    expect(after).toMatchObject({ code: 0, output: { orders: [] } });
    expect(again).toEqual({ code: 2, output: { error: expect.stringMatching(/^not due: /) } });
    expect(activation).toEqual({ code: 1, output: { error: expect.stringMatching(/^propose-only: /), code: "P0001" } });
  });

  test("a nudge after a quiet training day, once; then a gap question, its answer, and the fact", async () => {
    const { pg } = await seeded();
    const { deps } = recording(pg, THURSDAY);
    const nudge = await run(["nudge"], io(), deps);
    const nudgeAgain = await run(["nudge"], io(), deps);
    const gaps = await run(["gaps"], io(), deps);
    const gapsAgain = await run(["gaps"], io(), deps);
    const questionId = (gaps.output as { written: { id: string }[] }).written[0]!.id;
    await pgliteDb(pg, "bend_app").query("insert into trainer_answers (question_id, body) values ($1, 'Synthetic goal')", [questionId]);
    const due = (await run(["due"], io(), deps)).output as { orders: { duty: string; key?: string }[] };
    const fact = await run(["fact"], io({ key: "goal", value: "Synthetic goal", status: "confirmed", source: "answer" }), deps);
    const learned = await run(["fact"], io({ key: "synthetic_habit", value: 3, status: "inferred", source: "synthetic notes" }), deps);
    const dueAfter = (await run(["due"], io(), deps)).output as { orders: { duty: string; key?: string }[] };
    const owner = pgliteDb(pg);
    const notes = await owner.query("select kind, letter, body from session_notes");
    const facts = await owner.query("select key, value, status from profile_facts");
    await pg.close();

    expect(nudge).toEqual({ code: 0, output: { written: [ROW], skipped: [] } });
    expect(notes).toEqual([{ kind: "pre", letter: "C", body: "Short on time? A shorter C still counts: the first two exercises, then call it a day." }]);
    expect(nudgeAgain).toEqual({ code: 2, output: { error: expect.stringMatching(/^not due: /) } });
    expect(gaps).toEqual({ code: 0, output: { written: [{ ...ROW, table: "trainer_questions" }], skipped: [] } });
    expect(gapsAgain).toEqual({ code: 2, output: { error: "not due: a question is open, or nothing is missing" } });
    expect(due.orders.map((o) => [o.duty, o.key ?? null])).toEqual([
      ["session", null],
      ["session", null],
      ["fact", "goal"],
      ["ask", "session_minutes"],
    ]);
    expect(fact).toEqual({ code: 0, output: { written: [{ ...ROW, table: "profile_facts" }], skipped: [] } });
    expect(learned).toEqual({ code: 0, output: { written: [{ ...ROW, table: "profile_facts" }], skipped: [] } });
    expect(dueAfter.orders.map((o) => [o.duty, o.key ?? null])).toEqual([
      ["session", null],
      ["session", null],
      ["ask", "session_minutes"],
    ]);
    expect(facts).toEqual(
      expect.arrayContaining([
        { key: "goal", value: "Synthetic goal", status: "confirmed" },
        { key: "synthetic_habit", value: 3, status: "inferred" },
      ]),
    );
  });
});

describe("gaps", () => {
  test("an answer to a question asked before the context window becomes a fact order, and the question is not asked again", async () => {
    const { pg } = await seeded();
    const goal = "What do you most want from training right now?";
    const [asked] = (
      await pg.query<{ id: string }>("insert into trainer_questions (body, options, created_at) values ($1, $2, '2026-09-01T08:00:00Z') returning id::text as id", [
        goal,
        JSON.stringify(["Get stronger", "Stay consistent"]),
      ])
    ).rows;
    await pgliteDb(pg, "bend_app").query("insert into trainer_answers (question_id, body) values ($1, 'Stay consistent')", [asked!.id]);
    const { deps, writes } = recording(pg, THURSDAY);
    const due = (await run(["due"], io(), deps)).output as { orders: { duty: string; key?: string; answer?: string }[] };
    const gapOrders = due.orders.filter((o) => o.duty === "fact" || o.duty === "ask");
    const gaps = await run(["gaps"], io(), deps);
    await pg.close();
    expect(gapOrders.map((o) => [o.duty, o.key, o.answer ?? null])).toEqual([
      ["fact", "goal", "Stay consistent"],
      ["ask", "session_minutes", null],
    ]);
    expect(gaps.code).toBe(0);
    expect(writes().length).toBe(1);
  });
});

describe("plans stay proposals", () => {
  test("neither routine file mentions plan activation", () => {
    const files = ["scripts/routine.ts", "scripts/routine-core.ts"];
    expect(files.filter((file) => /activate/i.test(readFileSync(join(ROOT, file), "utf8")))).toEqual([]);
  });

  test("the door to scripts/trainer.ts refuses every command but its five", () => {
    const { deps, opened } = untouchable();
    for (const name of ["activate-plan", "promote", ""]) {
      expect(() => trainer(deps, name as never, [])).toThrow("the routine runs only these scripts/trainer.ts commands: context, note, ask, fact, propose-plan");
    }
    expect(opened).toEqual([]);
  });
});

describe("the CLI process", () => {
  test("a database error that quotes the connection string prints it redacted", async () => {
    const server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        const sent = String(request.headers["neon-connection-string"]);
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: `cannot connect with ${sent}: password ${new URL(sent).password}`, code: "28P01" }));
      });
    });
    const sockets = new Set<Socket>();
    server.on("connection", (socket: Socket) => sockets.add(socket));
    await new Promise<void>((ok, fail) => server.once("error", fail).listen(47456, "127.0.0.1", () => ok()));
    try {
      const proc = Bun.spawn({
        cmd: [process.execPath, "--preload", "./tests/scripts/local-neon.ts", "scripts/routine.ts", "due"],
        cwd: ROOT,
        env: { PATH: process.env.PATH ?? "", BEND_TRAINER_DATABASE_URL: `postgres://bend_trainer:${SECRET}@127.0.0.1:47456/bend` },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
      expect(JSON.parse(stderr)).toEqual({
        error: expect.stringMatching(/^cannot connect with postgresql:\/\/bend_trainer:<redacted>@127\.0\.0\.1:47456\/bend\S*: password <redacted>$/),
        code: "28P01",
      });
      expect(`${stdout}${stderr}`).not.toContain(SECRET);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});

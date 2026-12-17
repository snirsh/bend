import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { run, type Deps, type Io } from "../../scripts/trainer.ts";
import type { Db } from "../../server/db.ts";
import { grantsSql, migratedPglite, migrations, pgliteDb } from "../db/harness.ts";
import { fixturePlan } from "../fixtures/plan.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SECRET = "synthetic-secret-pw";
const URL_AS_TRAINER = `postgres://bend_trainer:${SECRET}@db.invalid/bend`;
const NOW = new Date("2026-12-04T12:00:00Z");
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const io = (input?: unknown, files: Record<string, string> = {}): Io => ({
  stdin: async () => (typeof input === "string" ? input : JSON.stringify(input)),
  readFile: async (path) => files[path] ?? Promise.reject(new Error(`ENOENT: ${path}`)),
});

const asTrainer = (pg: PGlite, env: Deps["env"] = { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER }): Deps => ({
  env,
  db: () => pgliteDb(pg, "bend_trainer"),
  now: () => NOW,
});

/** A database that fails every call, and records each connection. */
const untouchable = () => {
  const opened: string[] = [];
  const fail = (): never => {
    throw new Error("the database was touched");
  };
  const deps: Deps = {
    env: { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER },
    db: (url): Db => (opened.push(url), { query: fail, readOnlySnapshot: fail }),
    now: () => NOW,
  };
  return { deps, opened };
};

const proposal = (edit: (p: any) => void = () => {}) => {
  const p = {
    rationale: "Three days fit the new job",
    plan: { ...JSON.parse(JSON.stringify(fixturePlan)), minSessionsPerWeek: 2 },
    trainingDays: [0, 2, 4],
    slotsPerWeek: 3,
    effectiveWeek: "2026-12-06",
  };
  edit(p);
  return p;
};

let pg: PGlite;
let owner: Db;
let session: string;
beforeAll(async () => {
  pg = await migratedPglite();
  owner = pgliteDb(pg);
  const [row] = await owner.query(
    "insert into sessions (source_ref, date, label, source) values ('sheet-note', '2026-12-01', 'M', 'import_xlsx') returning id::text as id",
  );
  session = String(row!.id);
});
afterAll(() => pg.close());

const stored = async (table: string, id: unknown, columns: string) => (await owner.query(`select ${columns} from ${table} where id = $1`, [id]))[0];

describe("writes as bend_trainer", () => {
  test("propose-plan stores a proposal with the rationale as its reason and replies with its id", async () => {
    const result = await run(["propose-plan"], io(proposal()), asTrainer(pg));
    expect(result).toEqual({ code: 0, output: { table: "plan_revisions", id: expect.any(String), createdAt: expect.stringMatching(ISO) } });
    expect(
      await stored("plan_revisions", (result.output as { id: string }).id, "author, status, reason, plan, based_on, training_days, slots_per_week, effective_week::text"),
    ).toEqual({
      author: "trainer",
      status: "proposed",
      reason: "Three days fit the new job",
      plan: { ...fixturePlan, minSessionsPerWeek: 2 },
      based_on: null,
      training_days: [0, 2, 4],
      slots_per_week: 3,
      effective_week: "2026-12-06",
    });
  });

  test("propose-plan reads --file instead of stdin", async () => {
    const result = await run(["propose-plan", "--file", "p.json"], io(undefined, { "p.json": JSON.stringify(proposal((p) => delete p.effectiveWeek)) }), asTrainer(pg));
    expect(result.code).toBe(0);
    expect(await stored("plan_revisions", (result.output as { id: string }).id, "effective_week")).toEqual({ effective_week: null });
  });

  test("a note on a session with a rotation letter takes that letter, unless --letter names another", async () => {
    const [row] = await owner.query(`
      with s as (
        insert into sessions (client_key, date, label, letter, source) values ('note-key-b', '2026-12-02', 'B', 'B', 'sync') returning id
      ), x as (
        insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
        select id, 1, 'squat', 'squat', 1, 80, 8, 2 from s
      )
      select id::text as id from s`);
    const lettered = String(row!.id);
    const inherited = await run(["note", "--session", lettered], io({ body: "Hold the load" }), asTrainer(pg));
    const named = await run(["note", "--session", lettered, "--letter", "C"], io({ body: "Next C, add a set" }), asTrainer(pg));
    const columns = "kind, session_id::text as session, letter, week_start::text as week";
    expect(await stored("session_notes", (inherited.output as { id: string }).id, columns)).toEqual({ kind: "review", session: lettered, letter: "B", week: null });
    expect(await stored("session_notes", (named.output as { id: string }).id, columns)).toEqual({ kind: "review", session: lettered, letter: "C", week: null });
  });

  test("a note on a history session with no rotation letter has none", async () => {
    const result = await run(["note", "--session", session], io({ body: "Sheet day" }), asTrainer(pg));
    expect(await stored("session_notes", (result.output as { id: string }).id, "letter")).toEqual({ letter: null });
  });

  test("--letter alone addresses the next workout of that letter, and --week a week", async () => {
    const pre = await run(["note", "--letter", "A"], io({ body: "Warm up longer" }), asTrainer(pg));
    const week = await run(["note", "--week", "2026-12-06"], io({ body: "Deload week" }), asTrainer(pg));
    const columns = "kind, session_id, letter, week_start::text as week";
    expect(await stored("session_notes", (pre.output as { id: string }).id, columns)).toEqual({ kind: "pre", session_id: null, letter: "A", week: null });
    expect(await stored("session_notes", (week.output as { id: string }).id, columns)).toEqual({ kind: "week", session_id: null, letter: null, week: "2026-12-06" });
  });

  test("note stores a review of the session, by the trainer", async () => {
    const result = await run(["note", "--session", session], io({ body: "Good depth on the squats" }), asTrainer(pg));
    expect(result).toMatchObject({ code: 0, output: { table: "session_notes" } });
    expect(await stored("session_notes", (result.output as { id: string }).id, "author, kind, session_id::text, body")).toEqual({
      author: "trainer",
      kind: "review",
      session_id: session,
      body: "Good depth on the squats",
    });
  });

  test.each([
    [
      "a question with options and context",
      { body: "Sleep ok?", options: ["yes", "no"], context: "Two rough nights" },
      { options: ["yes", "no"], context: "Two rough nights" },
    ],
    ["a bare question", { kind: "question", body: "Sleep ok?" }, { options: null, context: null }],
  ])("ask stores %s", async (_, input, expected) => {
    const result = await run(["ask"], io(input), asTrainer(pg));
    expect(await stored("trainer_questions", (result.output as { id: string }).id, "body, options, context, proposal_id")).toEqual({
      body: "Sleep ok?",
      proposal_id: null,
      ...expected,
    });
  });

  test("ask stores a plan-approval question with the options fixed to accept and reject", async () => {
    const proposed = (await run(["propose-plan"], io(proposal()), asTrainer(pg))).output as { id: string };
    const result = await run(["ask"], io({ kind: "plan-approval", proposal: proposed.id, body: "Adopt the 3-day plan?" }), asTrainer(pg));
    expect(await stored("trainer_questions", (result.output as { id: string }).id, "body, options, proposal_id::text")).toEqual({
      body: "Adopt the 3-day plan?",
      options: ["accept", "reject"],
      proposal_id: proposed.id,
    });
  });

  test.each([
    ["an object", { hours: 6 }],
    ["a list", [6, 7]],
    ["a string", "six"],
    ["null", null],
  ])("fact stores a value that is %s as that JSON value", async (_, value) => {
    const result = await run(["fact"], io({ key: "sleep", value, status: "inferred", source: "sessions", asOf: "2026-12-01" }), asTrainer(pg));
    expect(await stored("profile_facts", (result.output as { id: string }).id, "key, value, status, source, as_of::text")).toEqual({
      key: "sleep",
      value,
      status: "inferred",
      source: "sessions",
      as_of: "2026-12-01",
    });
  });

  test("a write the database refuses exits 1 with its SQLSTATE", async () => {
    const [active] = await owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic', '{}') returning id::text as id");
    const result = await run(["ask"], io({ kind: "plan-approval", proposal: active!.id, body: "Adopt?" }), asTrainer(pg));
    expect(result).toEqual({ code: 1, output: { error: expect.stringContaining("must name a proposed revision"), code: "P0001" } });
  });
});

const NO_PROPOSAL = "no such proposal, or the gate of db/migrations/0002_trainer_gate.sql is missing or disabled";

describe("activate-plan", () => {
  test("is refused inside the 14-day window, then allowed once Snir accepts, and copies the proposal", async () => {
    const fresh = await migratedPglite();
    const deps = asTrainer(fresh);
    const { id } = (await run(["propose-plan"], io(proposal()), deps)).output as { id: string };
    const refused = await run(["activate-plan", "--proposal", id], io(), deps);
    const question = (await run(["ask"], io({ kind: "plan-approval", proposal: id, body: "Adopt it?" }), deps)).output as { id: string };
    await pgliteDb(fresh, "bend_app").query("insert into trainer_answers (question_id, body) values ($1, 'accept')", [question.id]);
    const activated = await run(["activate-plan", "--proposal", id], io(), deps);
    const rows = (
      await fresh.query(
        "select id::text, status, based_on::text, author, reason, plan, training_days, slots_per_week, effective_week::text from plan_revisions order by status",
      )
    ).rows;
    await fresh.close();

    expect(refused).toEqual({ code: 1, output: { error: expect.stringMatching(/^propose-only: /), code: "P0001" } });
    expect(activated).toEqual({ code: 0, output: { table: "plan_revisions", id: expect.any(String), createdAt: expect.stringMatching(ISO) } });
    const copy = {
      author: "trainer",
      reason: "Three days fit the new job",
      plan: { ...fixturePlan, minSessionsPerWeek: 2 },
      training_days: [0, 2, 4],
      slots_per_week: 3,
      effective_week: "2026-12-06",
    };
    expect(rows).toEqual([
      { id: (activated.output as { id: string }).id, status: "active", based_on: id, ...copy },
      { id, status: "proposed", based_on: null, ...copy },
    ]);
  });

  test.each([
    ["an unknown id", () => crypto.randomUUID()],
    [
      "an active revision",
      async () =>
        String(
          (await owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic', '{}') returning id::text as id"))[0]!.id,
        ),
    ],
  ])("of %s is no such proposal", async (_, id) => {
    expect(await run(["activate-plan", "--proposal", await id()], io(), asTrainer(pg))).toEqual({ code: 1, output: { error: NO_PROPOSAL } });
  });

  test.each([
    ["disabled", "disable trigger"],
    ["set to fire only on replicas", "enable replica trigger"],
  ])("with the gate %s by the owner it activates nothing", async (_, alter) => {
    const fresh = await migratedPglite();
    const deps = asTrainer(fresh);
    const { id } = (await run(["propose-plan"], io(proposal()), deps)).output as { id: string };
    const question = (await run(["ask"], io({ kind: "plan-approval", proposal: id, body: "Adopt it?" }), deps)).output as { id: string };
    await pgliteDb(fresh, "bend_app").query("insert into trainer_answers (question_id, body) values ($1, 'accept')", [question.id]);
    await fresh.exec(`alter table plan_revisions ${alter} plan_revisions_trainer_gate`);
    const result = await run(["activate-plan", "--proposal", id], io(), deps);
    const active = (await fresh.query("select count(*)::int as n from plan_revisions where status = 'active'")).rows;
    await fresh.close();
    expect(result).toEqual({ code: 1, output: { error: NO_PROPOSAL } });
    expect(active).toEqual([{ n: 0 }]);
  });

  // Without 0002 the trainer's grants would let the copy in unchecked, so the CLI must not report an activation there.
  test("on a database without migration 0002 it activates nothing", async () => {
    const bare = new PGlite();
    await bare.exec(migrations[0]!);
    await bare.exec("create role bend_app login; create role bend_trainer login;");
    await bare.exec(grantsSql);
    const [row] = await pgliteDb(bare, "bend_trainer").query(
      "insert into plan_revisions (author, status, reason, plan) values ('trainer', 'proposed', 'Synthetic', '{}') returning id::text as id",
    );
    const result = await run(["activate-plan", "--proposal", String(row!.id)], io(), asTrainer(bare));
    const active = (await bare.query("select count(*)::int as n from plan_revisions where status = 'active'")).rows;
    await bare.close();
    expect(result).toEqual({ code: 1, output: { error: NO_PROPOSAL } });
    expect(active).toEqual([{ n: 0 }]);
  });
});

describe("--dry-run", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  test.each([
    [
      ["propose-plan"],
      proposal(),
      {
        table: "plan_revisions",
        row: {
          author: "trainer",
          status: "proposed",
          reason: "Three days fit the new job",
          plan: { ...fixturePlan, minSessionsPerWeek: 2 },
          training_days: [0, 2, 4],
          slots_per_week: 3,
          effective_week: "2026-12-06",
        },
      },
    ],
    [["activate-plan", "--proposal", id], undefined, { activate: id }],
    [["note", "--session", id], { body: "Good" }, { table: "session_notes", row: { author: "trainer", kind: "review", session_id: id, body: "Good" } }],
    [["note", "--week", "2026-12-06"], { body: "Good" }, { table: "session_notes", row: { author: "trainer", kind: "week", week_start: "2026-12-06", body: "Good" } }],
    [
      ["ask"],
      { kind: "plan-approval", proposal: id, body: "Adopt?" },
      { table: "trainer_questions", row: { body: "Adopt?", options: ["accept", "reject"], proposal_id: id } },
    ],
    [["fact"], { key: "k", value: 1, status: "confirmed", source: "snir" }, { table: "profile_facts", row: { key: "k", value: 1, status: "confirmed", source: "snir" } }],
  ])("%p prints what it would insert and touches no database", async (argv, input, expected) => {
    const { deps, opened } = untouchable();
    expect(await run([...argv, "--dry-run"], io(input), deps)).toEqual({ code: 0, output: { dryRun: true, ...expected } });
    expect(opened).toEqual([]);
  });
});

describe("bad input exits 2 before any connection", () => {
  test.each([
    ["an unknown command", ["promote"], undefined, /^usage: bun scripts\/trainer\.ts/],
    ["no command", [], undefined, /^usage: /],
    ["an unknown flag", ["propose-plan", "--force"], proposal(), /Unknown option '--force'/],
    ["--dry-run on context", ["context", "--dry-run"], undefined, /Unknown option '--dry-run'/],
    ["input that is not JSON", ["propose-plan"], "{", /^stdin is not valid JSON/],
    ["a --file that cannot be read", ["propose-plan", "--file", "missing.json"], undefined, /^cannot read missing\.json/],
    [
      "a plan the engine refuses",
      ["propose-plan"],
      proposal((p) => (p.plan.days.B.blocks[1].exercise = "deadlift")),
      /^plan\.days\.B\.blocks\[1\]\.exercise: must be a catalog id/,
    ],
    ["an unknown plan key", ["propose-plan"], proposal((p) => (p.plan.extra = 1)), /^plan\.extra: unknown key/],
    ["a day with no blocks", ["propose-plan"], proposal((p) => (p.plan.days.B.blocks = [])), /^plan\.days\.B\.blocks: must hold at least one block/],
    [
      "a day whose bridge drops every exercise",
      ["propose-plan"],
      proposal((p) => p.plan.bridgeSwaps.push({ from: "curl", to: "rdl" })),
      /^plan\.days\.C\.blocks: must keep at least one exercise in a bridge/,
    ],
    ["21 sets of an exercise", ["propose-plan"], proposal((p) => (p.plan.catalog[0].sets = 21)), /^plan\.catalog\[0\]\.sets: must be an integer from 1 to 20/],
    ["training day 5 (Friday)", ["propose-plan"], proposal((p) => (p.trainingDays = [0, 5])), /^trainingDays\[1\]: must be an integer from 0 to 4, got 5/],
    ["no training days", ["propose-plan"], proposal((p) => (p.trainingDays = [])), /^trainingDays: must name at least one day/],
    ["a repeated training day", ["propose-plan"], proposal((p) => (p.trainingDays = [2, 2])), /^trainingDays: must not repeat a day/],
    ["6 slots a week", ["propose-plan"], proposal((p) => (p.slotsPerWeek = 6)), /^slotsPerWeek: must be an integer from 1 to 5, got 6/],
    ["minSessionsPerWeek 0", ["propose-plan"], proposal((p) => (p.plan.minSessionsPerWeek = 0)), /^plan\.minSessionsPerWeek: must be an integer from 1 to 5, got 0/],
    ["no rationale", ["propose-plan"], proposal((p) => delete p.rationale), /^rationale: missing/],
    ["a blank rationale", ["propose-plan"], proposal((p) => (p.rationale = " ")), /^rationale: must be a non-empty string/],
    ["no week settings", ["propose-plan"], proposal((p) => delete p.slotsPerWeek), /^slotsPerWeek: missing/],
    ["an unknown key", ["propose-plan"], proposal((p) => (p.notes = "x")), /^notes: unknown key/],
    ["an effective week on a Monday", ["propose-plan"], proposal((p) => (p.effectiveWeek = "2026-12-07")), /^effectiveWeek: must be a Sunday/],
    ["no --proposal", ["activate-plan"], undefined, /^--proposal: must be a UUID, got undefined/],
    ["a --proposal that is not a UUID", ["activate-plan", "--proposal", "latest"], undefined, /^--proposal: must be a UUID/],
    ["a --session that is not a UUID", ["note", "--session", "today"], { body: "x" }, /^--session: must be a UUID/],
    ["a note with no body", ["note", "--session", "00000000-0000-4000-8000-000000000001"], {}, /^body: missing/],
    ["a note for no session, letter or week", ["note"], { body: "x" }, /a note needs --session, --letter or --week/],
    ["a --letter that is not A, B or C", ["note", "--letter", "D"], { body: "x" }, /^--letter: /],
    ["a --week that is not a Sunday", ["note", "--week", "2026-12-07"], { body: "x" }, /^--week: must be a Sunday, got 2026-12-07/],
    ["a --week that is not a date", ["note", "--week", "next"], { body: "x" }, /^--week: /],
    ["a week note with a letter", ["note", "--week", "2026-12-06", "--letter", "B"], { body: "x" }, /^--letter: cannot go with --week unless --session is given/],
    ["a question naming a proposal", ["ask"], { body: "x", proposal: "00000000-0000-4000-8000-000000000001" }, /^proposal: unknown key/],
    [
      "a plan-approval question with options",
      ["ask"],
      { kind: "plan-approval", proposal: "00000000-0000-4000-8000-000000000001", body: "x", options: ["yes"] },
      /^options: unknown key/,
    ],
    ["a plan-approval question with no proposal", ["ask"], { kind: "plan-approval", body: "x" }, /^proposal: missing/],
    ["an unknown kind", ["ask"], { kind: "poll", body: "x" }, /^kind: must be one of question, plan-approval/],
    ["no options", ["ask"], { body: "x", options: [] }, /^options: must hold at least one option/],
    ["an empty option", ["ask"], { body: "x", options: ["yes", ""] }, /^options\[1\]: must be a non-empty string/],
    ["a fact with an unknown status", ["fact"], { key: "k", value: 1, status: "guessed", source: "s" }, /^status: must be one of confirmed, inferred, retracted/],
    ["a fact with no value", ["fact"], { key: "k", status: "inferred", source: "s" }, /^value: missing/],
    ["a fact as of an impossible date", ["fact"], { key: "k", value: 1, status: "inferred", source: "s", asOf: "2026-02-30" }, /^asOf: must be a real YYYY-MM-DD date/],
    ["a fact value too large for a number", ["fact"], '{"key":"k","value":1e400,"status":"inferred","source":"s"}', /^value: must be a finite number, got Infinity/],
    [
      "a fact value with a number too large deep inside",
      ["fact", "--dry-run"],
      '{"key":"k","value":{"hours":[6,-1e400]},"status":"inferred","source":"s"}',
      /^value\.hours\[1\]: must be a finite number, got -Infinity/,
    ],
    [
      "a NUL in a fact value",
      ["fact"],
      { key: "k", value: { note: "a\u0000b" }, status: "inferred", source: "s" },
      /^value\.note: has a character the database cannot store/,
    ],
    [
      "a lone surrogate in a fact value",
      ["fact", "--dry-run"],
      { key: "k", value: ["\ud800"], status: "inferred", source: "s" },
      /^value\[0\]: has a character the database cannot store/,
    ],
    [
      "a NUL in a fact value's key",
      ["fact"],
      { key: "k", value: { "a\u0000": 1 }, status: "inferred", source: "s" },
      /^value: has a key with a character the database cannot store/,
    ],
    ["a NUL in a fact key", ["fact", "--dry-run"], { key: "k\u0000", value: 1, status: "inferred", source: "s" }, /^key: has a character the database cannot store/],
    ["a NUL in a note", ["note", "--session", "00000000-0000-4000-8000-000000000001"], { body: "a\u0000b" }, /^body: has a character the database cannot store/],
    ["a lone surrogate in an option", ["ask", "--dry-run"], { body: "x", options: ["yes", "\udc00"] }, /^options\[1\]: has a character the database cannot store/],
    ["a lone surrogate in a rationale", ["propose-plan"], proposal((p) => (p.rationale = "a\ud800")), /^rationale: has a character the database cannot store/],
    ["--weeks 0", ["context", "--weeks", "0"], undefined, /^--weeks: must be an integer from 1 to 52, got 0/],
    ["--weeks 53", ["context", "--weeks", "53"], undefined, /^--weeks: must be an integer from 1 to 52/],
    ["--weeks two", ["context", "--weeks", "two"], undefined, /^--weeks: must be an integer from 1 to 52, got "two"/],
  ])("%s", async (_, argv, input, error) => {
    const { deps, opened } = untouchable();
    expect(await run(argv, io(input), deps)).toEqual({ code: 2, output: { error: expect.stringMatching(error) } });
    expect(opened).toEqual([]);
  });

  test.each([
    ["no BEND_TRAINER_DATABASE_URL", {}, /^Set BEND_TRAINER_DATABASE_URL/],
    ["a URL that does not parse", { BEND_TRAINER_DATABASE_URL: `bend_trainer:${SECRET}@db.invalid` }, /^BEND_TRAINER_DATABASE_URL is not a valid URL\.$/],
    ["another role", { BEND_TRAINER_DATABASE_URL: `postgres://bend_app:${SECRET}@db.invalid/bend` }, /connects as "bend_app", not bend_trainer/],
    ["the owner", { BEND_TRAINER_DATABASE_URL: `postgres://neondb_owner:${SECRET}@db.invalid/bend` }, /connects as "neondb_owner", not bend_trainer/],
    ["BUN_CONFIG_VERBOSE_FETCH set", { BEND_TRAINER_DATABASE_URL: URL_AS_TRAINER, BUN_CONFIG_VERBOSE_FETCH: "curl" }, /^Unset BUN_CONFIG_VERBOSE_FETCH/],
  ])("%s", async (_, env, error) => {
    const { deps, opened } = untouchable();
    expect(await run(["context"], io(), { ...deps, env })).toEqual({ code: 2, output: { error: expect.stringMatching(error) } });
    expect(opened).toEqual([]);
  });
});

describe("context", () => {
  test("is the plan, the last N weeks of sessions and notes, open and recent questions, and the current facts", async () => {
    const fresh = await migratedPglite();
    await fresh.exec(`
      insert into plan_revisions (id, author, status, reason, plan, created_at)
        values ('00000000-0000-4000-8000-0000000000a1', 'app', 'active', 'Synthetic start', '{}', '2026-11-01T00:00:00Z');
      insert into plan_revisions (id, author, status, reason, plan, training_days, created_at)
        values ('00000000-0000-4000-8000-0000000000a2', 'trainer', 'proposed', 'Synthetic proposal', '{}', '{0,2,4}', '2026-11-26T00:00:00Z');

      -- 2026-11-20 is the first day of --weeks 2 before 2026-12-04 12:00 UTC.
      insert into sessions (source_ref, date, label, source) values ('sheet-old', '2026-11-19', 'M', 'import_xlsx');
      with s as (
        insert into sessions (id, source_ref, date, label, recovery, note, source)
        values ('00000000-0000-4000-8000-0000000000b1', 'sheet-7', '2026-11-20', 'M', 'Synthetic recovery', 'Synthetic note', 'import_xlsx') returning id
      )
      insert into session_sets (session_id, exercise_order, exercise_name, set_no, weight, weight_basis, reps, done)
      select id, 1, 'Synthetic press', 1, 40, 'per_hand', 10, true from s
      union all select id, 1, 'Synthetic press', 2, null, null, null, false from s;
      with s as (
        insert into sessions (id, client_key, date, label, letter, tags, source)
        values ('00000000-0000-4000-8000-0000000000b2', 'synthetic-key', '2026-11-25', 'B', 'B', '{rough-night}', 'sync') returning id
      )
      insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
      select id, 1, 'squat', 'squat', 1, 82.5, 8, 2 from s;

      insert into session_notes (author, kind, body, created_at) values ('trainer', 'pre', 'Old note', '2026-11-01T00:00:00Z');
      insert into session_notes (id, author, kind, session_id, body, created_at)
        values ('00000000-0000-4000-8000-0000000000c1', 'trainer', 'review', '00000000-0000-4000-8000-0000000000b2', 'Rough night, kept the load', '2026-11-25T20:00:00Z');

      insert into trainer_questions (id, body, created_at) values ('00000000-0000-4000-8000-0000000000d1', 'Open since October?', '2026-10-01T00:00:00Z');
      insert into trainer_questions (id, body, created_at) values ('00000000-0000-4000-8000-0000000000d2', 'Answered in October?', '2026-10-01T00:00:00Z');
      insert into trainer_answers (question_id, body, created_at) values ('00000000-0000-4000-8000-0000000000d2', 'yes', '2026-10-02T00:00:00Z');
      insert into trainer_questions (id, body, options, created_at) values ('00000000-0000-4000-8000-0000000000d3', 'Knee ok?', '["yes", "no"]', '2026-11-25T00:00:00Z');
      insert into trainer_answers (id, question_id, body, created_at) values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000d3', 'no', '2026-11-25T08:00:00Z');
      insert into trainer_questions (id, body, options, proposal_id, created_at)
        values ('00000000-0000-4000-8000-0000000000d4', 'Adopt it?', '["accept", "reject"]', '00000000-0000-4000-8000-0000000000a2', '2026-11-26T01:00:00Z');

      insert into profile_facts (key, value, source, created_at) values ('sleep', '7', 'snir', '2026-10-01T00:00:00Z');
      insert into profile_facts (key, value, source, status, as_of, created_at) values ('sleep', '6', 'trainer', 'inferred', '2026-11-01', '2026-11-01T00:00:00Z');
      insert into profile_facts (key, value, source, status, created_at) values ('injury', '"left knee"', 'snir', 'retracted', '2026-11-02T00:00:00Z');
    `);
    const result = await run(["context", "--weeks", "2"], io(), asTrainer(fresh));
    await fresh.close();
    expect(result.code).toBe(0);
    const output = result.output as Record<string, unknown>;
    expect(Object.keys(output).sort()).toEqual(["activePlan", "checkins", "facts", "notes", "pendingProposals", "questions", "sessions"]);
    expect(output.activePlan).toMatchObject({ id: "00000000-0000-4000-8000-0000000000a1", status: "active" });
    expect(output.pendingProposals).toMatchObject([{ id: "00000000-0000-4000-8000-0000000000a2", status: "proposed", trainingDays: [0, 2, 4] }]);
    expect(output.sessions).toEqual([
      {
        id: "00000000-0000-4000-8000-0000000000b1",
        seq: 2,
        date: "2026-11-20",
        label: "M",
        letter: null,
        source: "import_xlsx",
        tags: [],
        recovery: "Synthetic recovery",
        note: "Synthetic note",
        sets: [
          { exerciseOrder: 1, exerciseId: null, exerciseName: "Synthetic press", setNo: 1, weight: 40, weightBasis: "per_hand", reps: 10, rir: null, done: true },
          { exerciseOrder: 1, exerciseId: null, exerciseName: "Synthetic press", setNo: 2, weight: null, weightBasis: null, reps: null, rir: null, done: false },
        ],
      },
      {
        id: "00000000-0000-4000-8000-0000000000b2",
        seq: 3,
        date: "2026-11-25",
        label: "B",
        letter: "B",
        source: "sync",
        tags: ["rough-night"],
        recovery: null,
        note: null,
        sets: [{ exerciseOrder: 1, exerciseId: "squat", exerciseName: "squat", setNo: 1, weight: 82.5, weightBasis: null, reps: 8, rir: 2, done: true }],
      },
    ]);
    expect(output.notes).toEqual([
      {
        id: "00000000-0000-4000-8000-0000000000c1",
        author: "trainer",
        kind: "review",
        sessionId: "00000000-0000-4000-8000-0000000000b2",
        // Stored with no letter, as before the CLI copied it: the note takes its session's.
        letter: "B",
        weekStart: null,
        body: "Rough night, kept the load",
        revisionId: null,
        createdAt: "2026-11-25T20:00:00.000Z",
      },
    ]);
    expect(output.questions).toEqual([
      {
        id: "00000000-0000-4000-8000-0000000000d1",
        kind: "question",
        proposalId: null,
        proposal: null,
        body: "Open since October?",
        options: null,
        context: null,
        createdAt: "2026-10-01T00:00:00.000Z",
        answers: [],
      },
      {
        id: "00000000-0000-4000-8000-0000000000d3",
        kind: "question",
        proposalId: null,
        proposal: null,
        body: "Knee ok?",
        options: ["yes", "no"],
        context: null,
        createdAt: "2026-11-25T00:00:00.000Z",
        answers: [{ id: "00000000-0000-4000-8000-0000000000e1", body: "no", createdAt: "2026-11-25T08:00:00.000Z" }],
      },
      {
        id: "00000000-0000-4000-8000-0000000000d4",
        kind: "plan-approval",
        proposalId: "00000000-0000-4000-8000-0000000000a2",
        proposal: {
          id: "00000000-0000-4000-8000-0000000000a2",
          author: "trainer",
          status: "proposed",
          reason: "Synthetic proposal",
          basedOn: null,
          effectiveWeek: null,
          trainingDays: [0, 2, 4],
          slotsPerWeek: 3,
          plan: {},
          createdAt: "2026-11-26T00:00:00.000Z",
        },
        body: "Adopt it?",
        options: ["accept", "reject"],
        context: null,
        createdAt: "2026-11-26T01:00:00.000Z",
        answers: [],
      },
    ]);
    expect(output.facts).toEqual([
      { key: "injury", value: "left knee", status: "retracted", source: "snir", asOf: null, createdAt: "2026-11-02T00:00:00.000Z" },
      { key: "sleep", value: 6, status: "inferred", source: "trainer", asOf: "2026-11-01", createdAt: "2026-11-01T00:00:00.000Z" },
    ]);
  });

  test("holds the latest 30 check-ins, newest first, whatever --weeks says", async () => {
    const fresh = await migratedPglite();
    await fresh.exec(`
      insert into checkins (date, sleep_hours, bodyweight_kg)
        select date '2026-10-01' + n, case when n % 2 = 0 then 6.5 end, 70 + n / 10.0 from generate_series(0, 31) n;
      insert into checkins (date, sleep_hours, created_at) values ('2026-11-02', 8, '2026-11-02T06:00:00Z');
      insert into checkins (date, bodyweight_kg, created_at) values ('2026-11-02', 69.9, '2026-11-02T05:00:00Z');
    `);
    const result = await run(["context", "--weeks", "1"], io(), asTrainer(fresh));
    await fresh.close();
    const checkins = (result.output as { checkins: { date: string; sleepHours: number | null; bodyweightKg: number | null }[] }).checkins;
    expect(checkins).toHaveLength(30);
    expect(checkins.slice(0, 4)).toEqual([
      { date: "2026-11-02", sleepHours: 8, bodyweightKg: null },
      { date: "2026-11-02", sleepHours: null, bodyweightKg: 69.9 },
      { date: "2026-11-01", sleepHours: null, bodyweightKg: 73.1 },
      { date: "2026-10-31", sleepHours: 6.5, bodyweightKg: 73 },
    ]);
    expect(checkins.at(-1)).toEqual({ date: "2026-10-05", sleepHours: 6.5, bodyweightKg: 70.4 });
  });

  test("rounds sleep to hundredths and sends a bodyweight outside 1 to 1000 kg as null, so an extreme row cannot fail the read", async () => {
    const fresh = await migratedPglite();
    await fresh.exec(`
      insert into checkins (date, sleep_hours, bodyweight_kg) values
        ('2026-11-05', 7.256, 1e400), ('2026-11-04', null, 0.5), ('2026-11-03', null, 1000), ('2026-11-02', 6, 999.9), ('2026-11-01', null, 1);
    `);
    const result = await run(["context"], io(), asTrainer(fresh));
    await fresh.close();
    expect(result.code).toBe(0);
    expect((result.output as { checkins: unknown[] }).checkins).toEqual([
      { date: "2026-11-05", sleepHours: 7.26, bodyweightKg: null },
      { date: "2026-11-04", sleepHours: null, bodyweightKg: null },
      { date: "2026-11-03", sleepHours: null, bodyweightKg: null },
      { date: "2026-11-02", sleepHours: 6, bodyweightKg: 999.9 },
      { date: "2026-11-01", sleepHours: null, bodyweightKg: 1 },
    ]);
  });

  test("covers the last 4 weeks by default", async () => {
    const fresh = await migratedPglite();
    await fresh.exec(`
      insert into sessions (source_ref, date, label, source) values ('sheet-in', '2026-11-06', 'M', 'import_xlsx');
      insert into sessions (source_ref, date, label, source) values ('sheet-out', '2026-11-05', 'M', 'import_xlsx');
    `);
    const result = await run(["context"], io(), asTrainer(fresh));
    await fresh.close();
    expect((result.output as { sessions: { date: string }[] }).sessions.map((s) => s.date)).toEqual(["2026-11-06"]);
  });
});

describe("the CLI process", () => {
  /** Neon's driver posts to https://api.<host minus its first label>/sql; the preload sends it to the URL's own host and port. */
  const cli = async (args: readonly string[], url: string, env: Record<string, string> = {}) => {
    const proc = Bun.spawn({
      cmd: [process.execPath, "--preload", "./tests/scripts/local-neon.ts", "scripts/trainer.ts", ...args],
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", BEND_TRAINER_DATABASE_URL: url, ...env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, stdout, stderr };
  };

  type DbError = { readonly message: string; readonly code: string };
  /**
   * Answers every query as Neon answers a database error: HTTP 400 with a message and a SQLSTATE, here built from the
   * connection string the driver sent. `requests` counts the queries that reached it.
   */
  const database = async (error: (connectionString: string) => DbError) => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      request.resume();
      request.on("end", () => {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify(error(String(request.headers["neon-connection-string"]))));
      });
    });
    const sockets = new Set<Socket>();
    server.on("connection", (socket: Socket) => sockets.add(socket));
    await new Promise<void>((ok, fail) => server.once("error", fail).listen(47455, "127.0.0.1", () => ok()));
    return {
      requests: () => requests,
      close: () => {
        for (const socket of sockets) socket.destroy();
        return new Promise<void>((ok) => server.close(() => ok()));
      },
    };
  };
  const refusingDatabase = async () => (await database(() => ({ message: 'password authentication failed for user "bend_trainer"', code: "28P01" }))).close;

  // Port 9 on 127.0.0.1 is closed, so these never leave the machine.
  const CLOSED = (user: string) => `postgres://${user}:${SECRET}@127.0.0.1:9/bend`;

  test("a URL for another user exits 2 and names only the role", async () => {
    const { code, stdout, stderr } = await cli(["context"], CLOSED("bend_app"));
    expect({ code, stdout }).toEqual({ code: 2, stdout: "" });
    expect(JSON.parse(stderr)).toEqual({ error: expect.stringContaining('connects as "bend_app", not bend_trainer') });
  });

  test("with --allow-role-mismatch it goes on to connect", async () => {
    const { code, stdout, stderr } = await cli(["context", "--allow-role-mismatch"], CLOSED("bend_app"));
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(JSON.parse(stderr)).toEqual({ error: "database request failed", name: expect.any(String) });
  });

  test("a database error prints its message and SQLSTATE", async () => {
    const close = await refusingDatabase();
    try {
      const { code, stderr } = await cli(["context"], `postgres://bend_trainer:${SECRET}@127.0.0.1:47455/bend`);
      expect(code).toBe(1);
      expect(JSON.parse(stderr)).toEqual({ error: 'password authentication failed for user "bend_trainer"', code: "28P01" });
    } finally {
      await close();
    }
  });

  // The second password has the shape of a SQLSTATE, so the CLI prints the code that echoes it.
  test.each([
    ["synthetic%2Fsecret%22pw", 'synthetic/secret"pw', "28P01"],
    ["PW5X1", "PW5X1", "PW5X1"],
  ])("a database error that echoes the connection string and password %s prints them redacted", async (raw, decoded, code) => {
    const url = `postgres://bend_trainer:${raw}@127.0.0.1:47455/bend`;
    // The driver sends its own spelling of the URL, so the message quotes both.
    const standIn = await database((sent) => {
      const { password } = new URL(sent);
      return { message: `cannot connect with ${url} (sent as ${sent}): password ${password} is ${decodeURIComponent(password)}`, code: code === raw ? password : code };
    });
    try {
      const { code: exit, stdout, stderr } = await cli(["context"], url);
      expect({ exit, stdout }).toEqual({ exit: 1, stdout: "" });
      expect(JSON.parse(stderr)).toEqual({
        error: expect.stringMatching(
          /^cannot connect with <redacted> \(sent as postgresql:\/\/bend_trainer:<redacted>@127\.0\.0\.1:47455\/bend\?\S*\): password <redacted> is <redacted>$/,
        ),
        code: code === raw ? "<redacted>" : code,
      });
      for (const secret of [url, raw, decoded, JSON.stringify(decoded).slice(1, -1)]) expect(stderr).not.toContain(secret);
    } finally {
      await standIn.close();
    }
  });

  // JSON escapes a quote in the password; redacting after serializing would leave its backslash and break the JSON.
  test("a password with a quote is redacted from a dry run's output, which stays valid JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bend-trainer-"));
    const file = join(dir, "fact.json");
    writeFileSync(file, JSON.stringify({ key: 'note "Secret123', value: 'said "Secret123 twice', status: "inferred", source: "test" }));
    const { code, stdout } = await cli(["fact", "--dry-run", "--file", file], "postgres://bend_trainer:%22Secret123@127.0.0.1:9/bend");
    rmSync(dir, { recursive: true, force: true });
    expect(code).toBe(0);
    expect(stdout).not.toContain("Secret123");
    expect(JSON.parse(stdout)).toMatchObject({ dryRun: true, row: { key: "note <redacted>", value: "said <redacted> twice" } });
  });

  test("with BUN_CONFIG_VERBOSE_FETCH set it exits 2 before any request, as Bun would print the connection string", async () => {
    const standIn = await database(() => ({ message: "Synthetic refusal", code: "28P01" }));
    try {
      const { code, stdout, stderr } = await cli(["context"], `postgres://bend_trainer:${SECRET}@127.0.0.1:47455/bend`, { BUN_CONFIG_VERBOSE_FETCH: "curl" });
      expect({ code, stdout, requests: standIn.requests() }).toEqual({ code: 2, stdout: "", requests: 0 });
      expect(JSON.parse(stderr)).toEqual({ error: expect.stringMatching(/^Unset BUN_CONFIG_VERBOSE_FETCH/) });
      expect(stderr).not.toContain(SECRET);
    } finally {
      await standIn.close();
    }
  });

  test("the password never reaches stdout or stderr, on any failure", async () => {
    const close = await refusingDatabase();
    try {
      for (const [args, url] of [
        [["context"], `postgres://bend_trainer:${SECRET}@[::1`],
        [["context"], CLOSED("bend_app")],
        [["context", "--allow-role-mismatch"], CLOSED("bend_app")],
        [["context"], CLOSED("bend_trainer")],
        [["activate-plan", "--proposal", "00000000-0000-4000-8000-000000000001"], CLOSED("bend_trainer")],
        [["context"], `postgres://bend_trainer:${SECRET}@127.0.0.1:47455/bend`],
        [["context"], `http://bend_trainer:${SECRET}@127.0.0.1:9/bend`],
      ] as const) {
        const { code, stdout, stderr } = await cli(args, url);
        expect({ url, code, leaked: `${stdout}${stderr}`.includes(SECRET) }).toEqual({ url, code: expect.any(Number), leaked: false });
        expect(code).not.toBe(0);
      }
    } finally {
      await close();
    }
  });
});

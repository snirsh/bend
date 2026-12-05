import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Db, Row } from "../../server/db.ts";
import { migratedPglite, migrations, pgliteDb } from "./harness.ts";

// The trainer logs in as bend_trainer, so these run as that login (pgliteDb with a role), never under SET ROLE alone:
// the window starts at the trainer's first row in audit_log, whose actor is the login role.

const ORDERS = [
  ["0001, grants, 0002", 1],
  ["0001, 0002, grants", migrations.length],
] as const;

const COPIED = ["plan", "training_days", "slots_per_week", "week_starts_on", "effective_week"] as const;
type Copied = (typeof COPIED)[number];

let counter = 0;

/**
 * A proposal must be newer than the current plan, and PGlite's clock ticks in milliseconds where Postgres's ticks in
 * microseconds, so a proposal made in the millisecond of an earlier activation would tie with it. Waiting a tick keeps
 * each case's proposal newer, as it would be in production.
 */
const propose = async (db: Db, fields: Row = {}): Promise<string> => {
  await Bun.sleep(2);
  const row: Row = {
    author: "trainer",
    status: "proposed",
    reason: "Synthetic proposal",
    plan: JSON.stringify({ synthetic: ++counter }),
    training_days: [0, 2, 4],
    ...fields,
  };
  const columns = Object.keys(row);
  const [inserted] = await db.query(
    `insert into plan_revisions (${columns.join(", ")}) values (${columns.map((c, i) => (c === "plan" ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(", ")}) returning id::text as id`,
    Object.values(row),
  );
  return String(inserted!.id);
};

/** An active row based on `basedOn` that copies it, but for the `changed` columns (SQL expressions). */
const activate = (db: Pick<Db, "query">, basedOn: string, changed: Partial<Record<Copied, string>> = {}) =>
  db.query(
    `insert into plan_revisions (author, status, reason, based_on, ${COPIED.join(", ")})
     select 'trainer', 'active', 'Synthetic activation', p.id, ${COPIED.map((c) => changed[c] ?? `p.${c}`).join(", ")}
     from plan_revisions p where p.id = $1
     returning id::text as id, based_on::text as based_on`,
    [basedOn],
  );

const ask = async (db: Db, proposal: string, options: string | null = '["accept", "reject"]'): Promise<string> => {
  const [row] = await db.query("insert into trainer_questions (body, options, proposal_id) values ('Adopt it?', $1::jsonb, $2) returning id::text as id", [
    options,
    proposal,
  ]);
  return String(row!.id);
};

const answer = (db: Db, question: string, body: string, createdAt?: string) =>
  createdAt === undefined
    ? db.query("insert into trainer_answers (question_id, body) values ($1, $2)", [question, body])
    : db.query("insert into trainer_answers (question_id, body, created_at) values ($1, $2, $3)", [question, body, createdAt]);

/** A proposal and its approval question, answered in order with `answers`. */
const answered = async (trainer: Db, app: Db, ...answers: string[]): Promise<string> => {
  const proposal = await propose(trainer);
  const question = await ask(trainer, proposal);
  for (const [i, body] of answers.entries()) await answer(app, question, body, `2026-01-0${i + 1}T00:00:00Z`);
  return proposal;
};

/** "ok", or the SQLSTATE the statement failed with. */
const outcome = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? String(e),
  );

const PROPOSE_ONLY = { code: "P0001", message: expect.stringMatching(/^propose-only: /) };
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (e: { code?: string; message: string }) => ({ code: e.code, message: e.message }),
  );

/** A database whose trainer first wrote `ago` (an interval) ago, as the audit trigger would have logged it. */
const trainerSince = async (grantsAfter: number, ago: string): Promise<PGlite> => {
  const pg = await migratedPglite(grantsAfter);
  await pg.query(
    "insert into audit_log (actor, action, table_name, row_id, payload, at) values ('bend_trainer', 'INSERT', 'session_notes', 'synthetic', '{}', now() - $1::interval)",
    [ago],
  );
  return pg;
};

/**
 * A POSIX time zone, UTC in winter and UTC+1 in summer, whose clocks went forward (or back) at midnight a week ago.
 * Its days around that change are 23 (or 25) hours long.
 */
const clocksWentAWeekAgo = (direction: "forward" | "back"): string => {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const year = weekAgo.getUTCFullYear();
  const day = (Date.UTC(year, weekAgo.getUTCMonth(), weekAgo.getUTCDate()) - Date.UTC(year, 0, 1)) / 86_400_000;
  const halfAYearOn = (day + 180) % 365;
  return direction === "forward" ? `XST0XDT,${day}/0,${halfAYearOn}/0` : `XST0XDT,${halfAYearOn}/0,${day}/0`;
};

describe.each(ORDERS)("provisioned %s", (_, grantsAfter) => {
  let pg: PGlite;
  let trainer: Db;
  let app: Db;
  let owner: Db;
  beforeAll(async () => {
    pg = await migratedPglite(grantsAfter);
    trainer = pgliteDb(pg, "bend_trainer");
    app = pgliteDb(pg, "bend_app");
    owner = pgliteDb(pg);
  });
  afterAll(() => pg.close());

  describe("within the trainer's first 14 days", () => {
    test("activating a proposal nobody accepted is refused as propose-only", async () => {
      const proposal = await propose(trainer);
      expect(await refusal(activate(trainer, proposal))).toMatchObject(PROPOSE_ONLY);
    });

    test("a proposal that is only asked about, with no answer, is refused", async () => {
      const proposal = await answered(trainer, app);
      expect(await refusal(activate(trainer, proposal))).toMatchObject(PROPOSE_ONLY);
    });

    test("activating an accepted proposal is allowed, and the active row points at it", async () => {
      const proposal = await answered(trainer, app, "accept");
      expect(await activate(trainer, proposal)).toEqual([{ id: expect.any(String), based_on: proposal }]);
    });

    test("a later reject supersedes an earlier accept", async () => {
      const proposal = await answered(trainer, app, "accept", "reject");
      expect(await refusal(activate(trainer, proposal))).toEqual({ code: "P0001", message: expect.stringMatching(/^rejected: /) });
    });

    test("a later accept supersedes an earlier reject", async () => {
      const proposal = await answered(trainer, app, "reject", "accept");
      expect(await outcome(activate(trainer, proposal))).toBe("ok");
    });

    test("accepting another proposal does not let this one through", async () => {
      await answered(trainer, app, "accept");
      const proposal = await answered(trainer, app);
      expect(await refusal(activate(trainer, proposal))).toMatchObject(PROPOSE_ONLY);
    });

    test.each([
      ["repeatable read", { code: "P0001", message: expect.stringContaining("must run at READ COMMITTED") }],
      ["serializable", { code: "P0001", message: expect.stringContaining("must run at READ COMMITTED") }],
      ["read committed", null],
    ])("activating an accepted proposal in a %s transaction", async (isolation, expected) => {
      const proposal = await answered(trainer, app, "accept");
      await pg.exec("set session authorization bend_trainer");
      try {
        const refused = await refusal(
          pg.transaction(async (tx) => {
            await tx.exec(`set transaction isolation level ${isolation}`);
            await activate({ query: async (text, params = []) => (await tx.query<Row>(text, [...params])).rows }, proposal);
          }),
        );
        expect(refused).toEqual(expected);
      } finally {
        await pg.exec("set session authorization postgres");
      }
    });

    test("a proposal that was activated already is refused, so a retry adds no second active row", async () => {
      const proposal = await answered(trainer, app, "accept");
      expect(await outcome(activate(trainer, proposal))).toBe("ok");
      expect(await refusal(activate(trainer, proposal))).toEqual({ code: "P0001", message: expect.stringMatching(/^superseded: /) });
    });

    test("an accepted proposal older than the current plan is refused, so it cannot restore an older plan", async () => {
      const old = await propose(owner, { created_at: "2026-01-01T00:00:00Z" });
      await answer(app, await ask(trainer, old), "accept");
      await owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic newer plan', '{}')");
      expect(await refusal(activate(trainer, old))).toEqual({ code: "P0001", message: expect.stringMatching(/^superseded: /) });
    });

    test("an accepted proposal dated the same instant as the current plan is refused", async () => {
      const fresh = await migratedPglite(grantsAfter);
      const [own, its, theApp] = [pgliteDb(fresh), pgliteDb(fresh, "bend_trainer"), pgliteDb(fresh, "bend_app")];
      const tied = await propose(own, { created_at: "2026-02-01T00:00:00Z" });
      await answer(theApp, await ask(its, tied), "accept");
      await own.query("insert into plan_revisions (author, status, reason, plan, created_at) values ('snir', 'active', 'Synthetic tie', '{}', '2026-02-01T00:00:00Z')");
      const refused = await refusal(activate(its, tied));
      await fresh.close();
      expect(refused).toEqual({ code: "P0001", message: expect.stringMatching(/^superseded: /) });
    });

    // PGlite has one connection, so two activations cannot overlap here. What serialises them is the lock each takes
    // before its supersession check and keeps until its transaction ends; this checks it is still held at that point.
    test("an activation holds the trainer's activation lock until its transaction ends", async () => {
      const proposal = await answered(trainer, app, "accept");
      const held = await pg.transaction(async (tx) => {
        await tx.exec("set local session authorization bend_trainer");
        await tx.query(
          `insert into plan_revisions (author, status, reason, based_on, ${COPIED.join(", ")})
           select 'trainer', 'active', 'Synthetic activation', p.id, ${COPIED.map((c) => `p.${c}`).join(", ")}
           from plan_revisions p where p.id = $1`,
          [proposal],
        );
        return (await tx.query<{ n: number }>("select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted")).rows[0]!.n;
      });
      const after = (await pg.query<{ n: number }>("select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()")).rows[0]!.n;
      expect({ held, after }).toEqual({ held: 1, after: 0 });
    });

    // A trainer row dated when its transaction began could sort before rows made while the transaction stayed open, and
    // an activation could then pass for older than the plan it follows.
    test("in a transaction that stayed open, the trainer's proposal and activation are dated when they are inserted", async () => {
      const proposal = await answered(trainer, app, "accept");
      const lag = await pg.transaction(async (tx) => {
        await tx.exec("set local session authorization bend_trainer");
        await tx.exec("select pg_sleep(0.05)");
        const since = async (sql: string, params: unknown[] = []) =>
          (await tx.query<{ ms: number }>(`with r as (${sql} returning created_at) select (extract(epoch from r.created_at - now()) * 1000)::int as ms from r`, params))
            .rows[0]!.ms;
        return {
          proposed: await since("insert into plan_revisions (author, status, reason, plan) values ('trainer', 'proposed', 'Late proposal', '{}')"),
          activated: await since(
            `insert into plan_revisions (author, status, reason, based_on, ${COPIED.join(", ")})
             select 'trainer', 'active', 'Late activation', p.id, ${COPIED.map((c) => `p.${c}`).join(", ")} from plan_revisions p where p.id = $1`,
            [proposal],
          ),
        };
      });
      expect(lag.proposed).toBeGreaterThanOrEqual(40);
      expect(lag.activated).toBeGreaterThanOrEqual(40);
    });

    test("a proposal the trainer backdated by 30 days is still refused", async () => {
      const proposal = await propose(trainer, { created_at: "2025-01-01T00:00:00Z" });
      expect(await refusal(activate(trainer, proposal))).toMatchObject(PROPOSE_ONLY);
    });
  });

  test.each([
    ["the plan", { plan: `'{"changed": true}'::jsonb` }],
    ["the training days", { training_days: "'{0,1}'::smallint[]" }],
    ["the slots per week", { slots_per_week: "5" }],
    ["the effective week", { effective_week: "'2026-01-04'::date" }],
  ])("an active row that changes %s of an accepted proposal is refused", async (_, changed) => {
    const proposal = await answered(trainer, app, "accept");
    expect(await refusal(activate(trainer, proposal, changed))).toEqual({ code: "P0001", message: expect.stringContaining("must copy proposal") });
  });

  test("an active row with no based_on is refused", async () => {
    const insert = trainer.query("insert into plan_revisions (author, status, reason, plan) values ('trainer', 'active', 'Synthetic', '{}')");
    expect(await refusal(insert)).toEqual({ code: "P0001", message: expect.stringContaining("based on a proposed revision") });
  });

  test("an active row based on an active row is refused", async () => {
    const [active] = await owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic', '{}') returning id::text as id");
    expect(await refusal(activate(trainer, String(active!.id)))).toEqual({ code: "P0001", message: expect.stringContaining("based on a proposed revision") });
  });

  test.each(["snir", "app"])("the trainer cannot write a plan revision as %s", async (author) => {
    expect(await outcome(propose(trainer, { author }))).toBe("P0001");
  });

  test("the trainer cannot write a session note as snir", async () => {
    const insert = trainer.query("insert into session_notes (author, kind, body) values ('snir', 'pre', 'Synthetic')");
    expect(await outcome(insert)).toBe("P0001");
    expect(await outcome(trainer.query("insert into session_notes (author, kind, body) values ('trainer', 'pre', 'Synthetic')"))).toBe("ok");
  });

  test("the owner still writes active plans by hand, for any author", async () => {
    expect(await outcome(owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic', '{}')"))).toBe("ok");
    expect(await outcome(owner.query("insert into session_notes (author, kind, body) values ('snir', 'pre', 'Synthetic')"))).toBe("ok");
  });

  test("a plan-approval question must name a proposal", async () => {
    const [active] = await owner.query("insert into plan_revisions (author, status, reason, plan) values ('snir', 'active', 'Synthetic', '{}') returning id::text as id");
    expect(await outcome(ask(trainer, String(active!.id)))).toBe("P0001");
    expect(await outcome(ask(trainer, crypto.randomUUID()))).toBe("P0001");
  });

  test.each([
    ["other options", '["yes", "no"]'],
    ["the options reversed", '["reject", "accept"]'],
    ["no options", null],
  ])("a plan-approval question with %s is refused", async (_, options) => {
    expect(await outcome(ask(trainer, await propose(trainer), options))).toBe("23514");
  });

  test.each([
    ["yes", "P0001"],
    ["Accept", "P0001"],
    ["accept", "ok"],
    ["reject", "ok"],
  ])("bend_app answering a plan-approval question with %p: %s", async (body, expected) => {
    const question = await ask(trainer, await propose(trainer));
    expect(await outcome(answer(app, question, body))).toBe(expected);
  });

  test("an ordinary question takes any answer", async () => {
    const [question] = await trainer.query("insert into trainer_questions (body) values ('How did you sleep?') returning id::text as id");
    expect(await outcome(answer(app, String(question!.id), "yes"))).toBe("ok");
  });

  test.each(["plan_revisions", "session_notes", "trainer_questions", "profile_facts"])("bend_app cannot insert into %s", async (table) => {
    const rows: Record<string, string> = {
      plan_revisions: "(author, status, reason, plan) values ('app', 'proposed', 'Synthetic', '{}')",
      session_notes: "(author, kind, body) values ('snir', 'pre', 'Synthetic')",
      trainer_questions: "(body) values ('Synthetic?')",
      profile_facts: "(key, value, source) values ('synthetic', '1', 'test')",
    };
    expect(await outcome(app.query(`insert into ${table} ${rows[table]}`))).toBe("42501");
  });

  // grants.sql grants by table, so the columns 0002 adds are covered whichever ran first.
  test("the trainer writes the new columns and both roles read them", async () => {
    const proposal = await propose(trainer);
    const question = await ask(trainer, proposal);
    await trainer.query("insert into profile_facts (key, value, source, status) values ('synthetic-inferred', '1', 'test', 'inferred')");
    for (const db of [trainer, app]) {
      expect(await db.query("select proposal_id::text as proposal from trainer_questions where id = $1", [question])).toEqual([{ proposal }]);
      expect(await db.query("select status from profile_facts where key = 'synthetic-inferred'")).toEqual([{ status: "inferred" }]);
    }
  });

  const DATED: Readonly<Record<string, string>> = {
    plan_revisions: "(author, status, reason, plan, created_at) values ('trainer', 'proposed', 'Synthetic', '{}', $1)",
    session_notes: "(author, kind, body, created_at) values ('trainer', 'pre', 'Synthetic', $1)",
    trainer_questions: "(body, created_at) values ('Synthetic?', $1)",
    profile_facts: "(key, value, source, created_at) values ('synthetic', '1', 'test', $1)",
    exercises: "(id, name, equipment, category, created_at) values ('synthetic-' || gen_random_uuid(), 'Synthetic', 'machine', 'isolation', $1)",
  };
  test.each(Object.keys(DATED).flatMap((table) => ["2100-01-01T00:00:00Z", "2000-01-01T00:00:00Z"].map((at) => [table, at])))(
    "a row the trainer dates in %s at %s is stored at the time of its insert, while the owner's keeps its date",
    async (table, at) => {
      const insert = (db: Db) =>
        db.query(`insert into ${table} ${DATED[table]} returning abs(extract(epoch from created_at - now())) < 1 as now, created_at = $1 as given`, [at]);
      expect(await insert(trainer)).toEqual([{ now: true, given: false }]);
      expect(await insert(owner)).toEqual([{ now: false, given: true }]);
    },
  );

  test("a fact the owner inserts is confirmed by default, and an unknown status is refused", async () => {
    const [fact] = await owner.query("insert into profile_facts (key, value, source) values ('synthetic-owner', '1', 'snir') returning status");
    expect(fact).toEqual({ status: "confirmed" });
    expect(await outcome(trainer.query("insert into profile_facts (key, value, source, status) values ('synthetic', '1', 'test', 'guessed')"))).toBe("23514");
  });

  describe("after the window", () => {
    test("15 days after the trainer's first write, it activates a proposal nobody answered", async () => {
      const fresh = await trainerSince(grantsAfter, "15 days");
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await propose(db);
      const activated = await outcome(activate(db, proposal));
      await fresh.close();
      expect(activated).toBe("ok");
    });

    test("13 days after the trainer's first write, it is still propose-only", async () => {
      const fresh = await trainerSince(grantsAfter, "13 days");
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await propose(db);
      const refused = await refusal(activate(db, proposal));
      await fresh.close();
      expect(refused).toMatchObject(PROPOSE_ONLY);
    });

    // 14 calendar days across a change of clocks are 335 or 337 hours.
    test.each([
      ["forward", "335 hours 30 minutes", PROPOSE_ONLY],
      ["back", "336 hours 30 minutes", null],
    ] as const)("after the clocks went %s, it lasts 336 hours: first write %s ago", async (direction, ago, expected) => {
      const fresh = await trainerSince(grantsAfter, ago);
      await fresh.exec(`set timezone = '${clocksWentAWeekAgo(direction)}'`);
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await propose(db);
      const refused = await refusal(activate(db, proposal));
      await fresh.close();
      expect(refused).toEqual(expected);
    });

    test("only the trainer's writes to plans, notes, questions and facts start it", async () => {
      const fresh = await migratedPglite(grantsAfter);
      await fresh.exec(`
        insert into audit_log (actor, action, table_name, row_id, payload, at) values
          ('bend_app', 'INSERT', 'sessions', 'synthetic', '{}', now() - interval '30 days'),
          ('postgres', 'INSERT', 'plan_revisions', 'synthetic', '{}', now() - interval '30 days'),
          ('bend_trainer', 'INSERT', 'exercises', 'synthetic', '{}', now() - interval '30 days')`);
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await propose(db);
      const refused = await refusal(activate(db, proposal));
      await fresh.close();
      expect(refused).toMatchObject(PROPOSE_ONLY);
    });

    test("a proposal Snir last rejected stays blocked", async () => {
      const fresh = await trainerSince(grantsAfter, "15 days");
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await answered(db, pgliteDb(fresh, "bend_app"), "accept", "reject");
      const refused = await refusal(activate(db, proposal));
      await fresh.close();
      expect(refused).toEqual({ code: "P0001", message: expect.stringMatching(/^rejected: /) });
    });

    test("an active row must still copy its proposal", async () => {
      const fresh = await trainerSince(grantsAfter, "15 days");
      const db = pgliteDb(fresh, "bend_trainer");
      const proposal = await propose(db);
      const refused = await refusal(activate(db, proposal, { slots_per_week: "5" }));
      await fresh.close();
      expect(refused).toEqual({ code: "P0001", message: expect.stringContaining("must copy proposal") });
    });
  });
});

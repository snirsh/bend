import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sessionKey } from "../../src/app/backup.ts";
import type { Db, Row } from "../../server/db.ts";
import { day, ex, rough, same } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";
import { grantsSql, migratedPglite, migrationSql, pgliteDb, type Role } from "./harness.ts";

const QUESTION = "00000000-0000-4000-8000-000000000002";
const CREDENTIAL = "synthetic-credential";

/** A valid row for each table; `n` keeps unique columns unique. */
const ROWS: Record<string, (n: number) => Row> = {
  exercises: (n) => ({ id: `synthetic-${n}`, name: "Synthetic press", equipment: "barbell", category: "compound" }),
  plan_revisions: () => ({ author: "trainer", status: "proposed", reason: "Synthetic change", plan: {} }),
  sessions: (n) => ({ client_key: `key-${n}`, date: "2026-01-04", label: "A", letter: "A", source: "app" }),
  // A set goes in with a new session of its own (insertSession), so its keys never clash.
  session_sets: () => ({ exercise_order: 1, exercise_id: "synthetic-press", exercise_name: "Synthetic press", set_no: 1, weight: 60, reps: 8, rir: 2 }),
  checkins: () => ({ date: "2026-01-04", sleep_hours: 8, energy: 3, soreness: 2 }),
  session_notes: () => ({ author: "trainer", kind: "pre", body: "Synthetic note" }),
  trainer_questions: () => ({ body: "Synthetic question?" }),
  trainer_answers: () => ({ question_id: QUESTION, body: "Synthetic answer" }),
  profile_facts: (n) => ({ key: "synthetic", value: { n }, source: "test" }),
  passkey_credentials: (n) => ({ credential_id: `credential-${n}`, public_key: new Uint8Array([1, 2]) }),
  passkey_counter_events: (n) => ({ credential_id: CREDENTIAL, counter: n }),
  passkey_revocations: () => ({ credential_id: CREDENTIAL, reason: "Synthetic loss" }),
  passkey_challenge_uses: (n) => ({ challenge: `challenge-${n}`, credential_id: CREDENTIAL }),
  audit_log: (n) => ({ actor: "test", action: "INSERT", table_name: "synthetic", row_id: `${n}`, payload: {} }),
};

/** What db/grants.sql grants each login role, written out from the design rather than read from the file. */
const GRANTS: Record<string, Record<Role, string>> = {
  exercises: { bend_app: "select", bend_trainer: "select insert" },
  plan_revisions: { bend_app: "select", bend_trainer: "select insert" },
  sessions: { bend_app: "select insert", bend_trainer: "select" },
  session_sets: { bend_app: "select insert", bend_trainer: "select" },
  checkins: { bend_app: "select insert", bend_trainer: "select" },
  session_notes: { bend_app: "select", bend_trainer: "select insert" },
  trainer_questions: { bend_app: "select", bend_trainer: "select insert" },
  trainer_answers: { bend_app: "select insert", bend_trainer: "select" },
  profile_facts: { bend_app: "select", bend_trainer: "select insert" },
  passkey_credentials: { bend_app: "select insert", bend_trainer: "" },
  passkey_counter_events: { bend_app: "select insert", bend_trainer: "" },
  passkey_revocations: { bend_app: "select insert", bend_trainer: "" },
  passkey_challenge_uses: { bend_app: "select insert", bend_trainer: "" },
  audit_log: { bend_app: "select", bend_trainer: "select" },
};

const ROLES: readonly Role[] = ["bend_app", "bend_trainer"];
const TABLES = Object.keys(GRANTS);

let counter = 0;
const placeholders = (row: Row, from = 0) => Object.keys(row).map((_, i) => `$${from + i + 1}`);
const insert = (db: Pick<Db, "query">, table: string, row: Row, suffix = "") =>
  db.query(`insert into ${table} (${Object.keys(row).join(", ")}) values (${placeholders(row).join(", ")}) ${suffix}`, Object.values(row));

const appSession = (fields: Row = {}): Row => ({ ...ROWS.sessions!(++counter), ...fields });
const sheetSession = (fields: Row = {}): Row =>
  appSession({
    client_key: null,
    letter: null,
    label: "M",
    source: "import_xlsx",
    source_ref: `sheet-${++counter}`,
    recovery: "Synthetic recovery",
    note: "Synthetic note",
    ...fields,
  });

/**
 * A session and one set in one statement, as the triggers require: a set goes in with its session, and an app
 * session has a set by commit. Returns the session's `columns`, or no row when `conflict` skipped it.
 */
const insertSession = (db: Pick<Db, "query">, session: Row, { set = ROWS.session_sets!(0), conflict = "", columns = "id::text as id" } = {}) =>
  db.query(
    `with s as (insert into sessions (${Object.keys(session).join(", ")}) values (${placeholders(session).join(", ")}) ${conflict} returning *),
     sets as (insert into session_sets (session_id, ${Object.keys(set).join(", ")}) select id, ${placeholders(set, Object.keys(session).length).join(", ")} from s)
     select ${columns} from s`,
    [...Object.values(session), ...Object.values(set)],
  );

const insertValid = (db: Db, table: string) =>
  table === "sessions" || table === "session_sets" ? insertSession(db, appSession()) : insert(db, table, ROWS[table]!(++counter));

const inOneTransaction = (pg: PGlite, work: (db: Pick<Db, "query">) => Promise<unknown>) =>
  pg.transaction((tx) => work({ query: async (text, params = []) => (await tx.query<Row>(text, [...params])).rows }));

/** "ok", or the SQLSTATE the statement failed with. */
const outcome = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? String(e),
  );

const owner = (pg: PGlite): Db => pgliteDb(pg);

/** Parent rows the valid rows point at, then one valid row in every table, as the owner. */
const seeded = async (): Promise<PGlite> => {
  const pg = await migratedPglite();
  await insert(owner(pg), "trainer_questions", { ...ROWS.trainer_questions!(0), id: QUESTION });
  await insert(owner(pg), "passkey_credentials", { ...ROWS.passkey_credentials!(0), credential_id: CREDENTIAL });
  for (const table of TABLES) await insertValid(owner(pg), table);
  return pg;
};

const catalogTables = async (pg: PGlite): Promise<string[]> =>
  (await pg.query<{ name: string }>("select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")).rows
    .map((r) => r.name)
    .sort();

const rowCount = async (pg: PGlite, table: string): Promise<number> => (await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

/** The primary key column, where it is not id. */
const KEYS: Record<string, string> = { passkey_credentials: "credential_id", passkey_challenge_uses: "challenge" };
const key = (table: string) => KEYS[table] ?? "id";
const ATTEMPTS = {
  select: (db: Db, table: string) => db.query(`select count(*) from ${table}`),
  insert: insertValid,
  update: (db: Db, table: string) => db.query(`update ${table} set ${key(table)} = ${key(table)}`),
  delete: (db: Db, table: string) => db.query(`delete from ${table}`),
  // cascade, so a table that others reference reaches its trigger instead of failing the foreign key check first.
  truncate: (db: Db, table: string) => db.query(`truncate ${table} cascade`),
} as const;
const OPS = Object.keys(ATTEMPTS) as (keyof typeof ATTEMPTS)[];

let pg: PGlite;
beforeAll(async () => {
  pg = await seeded();
});
afterAll(() => pg.close());

describe("the migration", () => {
  test("covers every table in the grant matrix and the valid-row fixtures", async () => {
    const tables = await catalogTables(pg);
    expect([...TABLES].sort()).toEqual(tables);
    expect(Object.keys(ROWS).sort()).toEqual(tables);
  });

  test("every table rejects UPDATE, DELETE and TRUNCATE, and every table but audit_log is audited", async () => {
    const { rows } = await pg.query<{ table: string; fn: string; type: number }>(`
      select c.relname as table, p.proname as fn, t.tgtype as type
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_proc p on p.oid = t.tgfoid
      where n.nspname = 'public' and not t.tgisinternal and t.tgenabled <> 'D'`);
    // pg_trigger.tgtype bits: 1 row, 2 before, then 4 insert, 8 delete, 16 update, 32 truncate.
    const label = (fn: string, type: number) =>
      [fn, type & 2 ? "before" : "after", type & 1 ? "row" : "statement", ...["insert", "delete", "update", "truncate"].filter((_, i) => type & (4 << i))].join(" ");
    const appendOnly = ["bend_append_only before row delete update", "bend_append_only before statement truncate"];
    const audited = [...appendOnly, "bend_audit_insert after row insert"];
    const stamped = "bend_trainer_created_at before row insert";
    const own: Record<string, readonly string[]> = {
      sessions: ["bend_client_key_sha256 before row insert", "bend_session_has_sets after row insert"],
      session_sets: ["bend_sets_with_session before row insert"],
      plan_revisions: ["bend_trainer_plan_gate before row insert", stamped],
      session_notes: ["bend_trainer_note_author before row insert", stamped],
      trainer_questions: ["bend_approval_question before row insert", stamped],
      trainer_answers: ["bend_approval_answer before row insert"],
      profile_facts: [stamped],
      exercises: [stamped],
    };
    for (const table of await catalogTables(pg)) {
      const found = rows.filter((r) => r.table === table).map((r) => label(r.fn, r.type));
      const expected = table === "audit_log" ? appendOnly : [...audited, ...(own[table] ?? [])];
      expect({ table, triggers: found.sort() }).toEqual({ table, triggers: expected.sort() });
    }
  });
});

describe("grants", () => {
  const cases = ROLES.flatMap((role) =>
    TABLES.flatMap((table) => OPS.map((op) => [role, op, table, GRANTS[table]![role].split(" ").includes(op) ? "ok" : "42501"] as const)),
  );

  test.each(cases)("%s %s on %s: %s", async (role, op, table, expected) => {
    expect(await outcome(ATTEMPTS[op](pgliteDb(pg, role), table))).toBe(expected);
  });

  test.each(["update", "delete", "truncate"] as const)("the owner's %s fails on every table with the append-only error", async (op) => {
    for (const table of TABLES) {
      // Row triggers fire only on existing rows, so an empty table would pass vacuously.
      expect({ table, empty: (await rowCount(pg, table)) === 0 }).toEqual({ table, empty: false });
      expect({ table, outcome: await outcome(ATTEMPTS[op](owner(pg), table)) }).toEqual({ table, outcome: "P0001" });
    }
  });

  test.each([
    [
      "a member of another role",
      "create role bend_app login; create role bend_trainer login; create role bend_group; grant bend_group to bend_app;",
      "member of another role",
    ],
    ["missing", "create role bend_app login;", "bend_trainer does not exist"],
    ["unable to log in", "create role bend_app nologin; create role bend_trainer login;", "cannot log in"],
    ["able to create databases", "create role bend_app login createdb; create role bend_trainer login;", "elevated attributes"],
    ["a superuser", "create role bend_app login; create role bend_trainer login superuser;", "elevated attributes"],
  ])("the grants guard refuses a role that is %s", async (_label, roles, message) => {
    const fresh = new PGlite();
    await fresh.exec(migrationSql);
    await fresh.exec(roles);
    const error = await fresh.exec(grantsSql).then(
      () => null,
      (e: { code?: string; message: string }) => e,
    );
    await fresh.close();
    expect(error).toMatchObject({ code: "P0001", message: expect.stringContaining(message) });
  });
});

describe("audit_log", () => {
  // Each case gets its own database, so audit_log holds only that case's rows.
  test.each([
    ["bend_app", "sessions", ROWS.sessions!(1), "client_key"],
    ["bend_trainer", "plan_revisions", ROWS.plan_revisions!(1), "reason"],
  ] as const)("an insert by %s into %s is logged with the login role as actor", async (role, table, row, column) => {
    const fresh = await migratedPglite();
    await fresh.exec(`set session authorization ${role}`);
    const db = pgliteDb(fresh);
    // An app session goes in with a set, whose own audit row is not the one checked here.
    const [inserted] = table === "sessions" ? await insertSession(db, row) : await insert(db, table, row, "returning id::text");
    const { rows } = await fresh.query<Row>("select actor, action, table_name, row_id, payload from audit_log where table_name = $1", [table]);
    await fresh.close();
    expect(rows).toEqual([
      { actor: role, action: "INSERT", table_name: table, row_id: inserted!.id, payload: expect.objectContaining({ id: inserted!.id, [column]: (row as Row)[column] }) },
    ]);
  });

  // The trainer may read audit_log but not passkey_*, so passkey rows are logged with no columns and no credential id.
  test("passkey inserts are logged with their own id at most, and no payload", async () => {
    const fresh = await migratedPglite();
    await fresh.exec("set session authorization bend_app");
    const db = pgliteDb(fresh);
    await insert(db, "passkey_credentials", { ...ROWS.passkey_credentials!(0), credential_id: CREDENTIAL });
    const [event] = await insert(db, "passkey_counter_events", ROWS.passkey_counter_events!(7), "returning id::text");
    const [revocation] = await insert(db, "passkey_revocations", ROWS.passkey_revocations!(0), "returning id::text");
    await insert(db, "passkey_challenge_uses", ROWS.passkey_challenge_uses!(0));
    const { rows } = await fresh.query<Row>("select actor, table_name, row_id, payload from audit_log order by table_name");
    await fresh.close();
    expect(rows).toEqual([
      { actor: "bend_app", table_name: "passkey_challenge_uses", row_id: "", payload: {} },
      { actor: "bend_app", table_name: "passkey_counter_events", row_id: event!.id, payload: {} },
      { actor: "bend_app", table_name: "passkey_credentials", row_id: "", payload: {} },
      { actor: "bend_app", table_name: "passkey_revocations", row_id: revocation!.id, payload: {} },
    ]);
  });

  test("read as bend_trainer, no audit row holds a credential id", async () => {
    const credentials = (await pg.query<{ id: string }>("select credential_id as id from passkey_credentials")).rows.map((r) => r.id);
    const audit = await pgliteDb(pg, "bend_trainer").query("select table_name, to_jsonb(a)::text as text from audit_log a");
    expect(credentials.length).toBeGreaterThan(0);
    expect(audit.filter((r) => String(r.table_name).startsWith("passkey_")).length).toBeGreaterThan(0);
    expect(audit.filter((r) => credentials.some((id) => String(r.text).includes(id)))).toEqual([]);
  });
});

describe("CHECK constraints", () => {
  type Attempt = (db: Db) => Promise<unknown>;
  const set =
    (fields: Row, session = appSession()): Attempt =>
    (db) =>
      insertSession(db, session, { set: { ...ROWS.session_sets!(0), ...fields } });
  const sheetSet = (fields: Row) => set(fields, sheetSession());
  const sessionRow =
    (fields: Row): Attempt =>
    (db) =>
      insertSession(db, appSession(fields));
  const sheet =
    (fields: Row = {}): Attempt =>
    (db) =>
      insert(db, "sessions", sheetSession(fields));
  const plan =
    (fields: Row): Attempt =>
    (db) =>
      insert(db, "plan_revisions", { ...ROWS.plan_revisions!(0), ...fields });

  test.each([
    ["a valid set", "ok", set({})],
    ["weight 0", "23514", set({ weight: 0 })],
    ["negative weight", "23514", set({ weight: -5 })],
    ["weight NaN", "23514", set({ weight: Number.NaN })],
    ["weight Infinity", "23514", set({ weight: Number.POSITIVE_INFINITY })],
    ["reps -1", "23514", set({ reps: -1 })],
    // An integer column: 1.5 sent as a parameter (as the server sends it) is not an integer.
    ["reps 1.5", "22P02", set({ reps: 1.5 })],
    ["rir -1", "23514", set({ rir: -1 })],
    ["rir 11", "23514", set({ rir: 11 })],
    // App sets must carry every field (the trigger below), so the nullable columns are checked on spreadsheet sets.
    ["a spreadsheet set done with no weight", "23514", sheetSet({ weight: null })],
    ["a spreadsheet set done with no reps", "23514", sheetSet({ reps: null })],
    ["weight_basis per_hand", "ok", set({ weight_basis: "per_hand" })],
    ["weight_basis per_side", "23514", set({ weight_basis: "per_side" })],
    ["letter D", "23514", sessionRow({ letter: "D" })],
    ["letter a", "23514", sessionRow({ letter: "a" })],
    ["tag hungover", "23514", sessionRow({ tags: ["hungover"] })],
    ["tag rough-night", "ok", sessionRow({ tags: ["rough-night"] })],
    ["an app session with no client_key", "23514", sessionRow({ client_key: null })],
    ["a sync session with no letter", "23514", sessionRow({ source: "sync", letter: null })],
    ["an import session with no client_key", "23514", sessionRow({ source: "import", client_key: null })],
    ["a spreadsheet session labelled M with no letter", "ok", sheet()],
    ["a spreadsheet session with no source_ref", "23514", sheet({ source_ref: null })],
    ["a spreadsheet session with a client_key", "23514", sheet({ client_key: `sheet-key-${counter}` })],
    ["an app session whose label is not its letter", "23514", sessionRow({ label: "C", letter: "A" })],
    ["training_days [0, 2, 4]", "ok", plan({ training_days: [0, 2, 4] })],
    ["training_days with Friday", "23514", plan({ training_days: [0, 5] })],
    ["training_days with Saturday", "23514", plan({ training_days: [6] })],
    ["empty training_days", "23514", plan({ training_days: [] })],
    ["training_days containing NULL", "23514", plan({ training_days: [0, null] })],
    ["NULL training_days", "23502", plan({ training_days: null })],
    ["slots_per_week 0", "23514", plan({ slots_per_week: 0 })],
    ["slots_per_week 6", "23514", plan({ slots_per_week: 6 })],
    ["slots_per_week 5", "ok", plan({ slots_per_week: 5 })],
    ["effective_week on a Sunday", "ok", plan({ effective_week: "2026-01-04" })],
    ["effective_week on a Monday", "23514", plan({ effective_week: "2026-01-05" })],
  ])("%s: %s", async (_label, expected, attempt) => {
    expect(await outcome(attempt(owner(pg)))).toBe(expected);
  });
});

describe("a session's sets go in with it", () => {
  const set = (fields: Row = {}) => ({ ...ROWS.session_sets!(0), ...fields });

  test.each(["bend_app", "owner"] as const)("a set for a session stored by an earlier transaction fails, as %s", async (who) => {
    const db = who === "owner" ? owner(pg) : pgliteDb(pg, who);
    const [session] = await insertSession(db, appSession());
    expect(await outcome(insert(db, "session_sets", set({ session_id: session!.id, set_no: 2 })))).toBe("P0001");
  });

  // created_at is the writer's to set, so it cannot be what ties a set to its session's transaction.
  test("a set may follow its session in a later statement of the same transaction, whatever created_at the session gave", async () => {
    const work = inOneTransaction(pg, async (db) => {
      await db.query("set local role bend_app");
      const [session] = await insert(db, "sessions", appSession({ created_at: "2026-01-04T00:00:00Z" }), "returning id");
      await insert(db, "session_sets", set({ session_id: session!.id }));
    });
    expect(await outcome(work)).toBe("ok");
  });

  // A savepoint inserts under a transaction id of its own, so its session no longer counts as this transaction's.
  test("a set after a savepoint that inserted its session fails", async () => {
    const work = inOneTransaction(pg, async (db) => {
      await db.query("savepoint session");
      const [session] = await insert(db, "sessions", appSession(), "returning id");
      await db.query("release savepoint session");
      await insert(db, "session_sets", set({ session_id: session!.id }));
    });
    expect(await outcome(work)).toBe("P0001");
  });

  test.each([
    ["no exercise_id", { exercise_id: null }],
    ["no weight", { weight: null }],
    ["no reps", { reps: null }],
    ["no rir", { rir: null }],
    ["not done", { done: false }],
  ])("an app set with %s fails, even with its session", async (_, fields) => {
    expect(await outcome(insertSession(pgliteDb(pg, "bend_app"), appSession(), { set: set(fields) }))).toBe("P0001");
  });

  test.each([
    ["no exercise_id", { exercise_id: null }],
    ["no rir", { rir: null }],
    ["not done, with no weight, reps or rir", { done: false, weight: null, reps: null, rir: null }],
  ])("a spreadsheet set with %s goes in with its session", async (_, fields) => {
    expect(await outcome(insertSession(owner(pg), sheetSession(), { set: set(fields) }))).toBe("ok");
  });
});

// A stored app session's client_key_sha256 turns away every later sync of that session, sets and all.
describe("an app session has a set by commit", () => {
  test("an app session committed with no set fails at commit, not at its insert", async () => {
    const row = appSession();
    let insertedAlone = false;
    const work = inOneTransaction(pg, async (db) => {
      await db.query("set local role bend_app");
      await insert(db, "sessions", row);
      insertedAlone = true;
    });
    expect(await outcome(work)).toBe("P0001");
    expect(insertedAlone).toBe(true);
    expect(await outcome(insert(owner(pg), "sessions", appSession()))).toBe("P0001");
    expect((await pg.query("select 1 from sessions where client_key = $1", [row.client_key])).rows).toEqual([]);
  });

  test("a spreadsheet session commits with no sets", async () => {
    expect(await outcome(insert(pgliteDb(pg, "bend_app"), "sessions", sheetSession()))).toBe("ok");
  });
});

describe("idempotent inserts", () => {
  const twice = async (row: Row, conflict: string) => {
    const app = pgliteDb(pg, "bend_app");
    const first = await insertSession(app, row, { conflict: `on conflict ${conflict} do nothing` });
    const second = await insertSession(app, row, { conflict: `on conflict ${conflict} do nothing` });
    return [first.length, second.length];
  };

  test("ON CONFLICT (client_key_sha256) DO NOTHING inserts an app session once", async () => {
    expect(await twice(ROWS.sessions!(++counter), "(client_key_sha256)")).toEqual([1, 0]);
  });

  test.each([
    ["an app session", () => appSession({ client_key: `key-é-${++counter}` })],
    ["a spreadsheet session", () => sheetSession()],
  ])("%s gets the SHA-256 of its UTF-8 client_key, whatever client_key_sha256 the insert gave", async (_, row) => {
    const given = row();
    const [stored] = await insertSession(
      pgliteDb(pg, "bend_app"),
      { ...given, client_key_sha256: Buffer.alloc(32, 7) },
      { columns: "encode(client_key_sha256, 'hex') as hash" },
    );
    const key = given.client_key as string | null;
    expect(stored!.hash).toBe(key === null ? null : createHash("sha256").update(key, "utf8").digest("hex"));
  });

  test("ON CONFLICT (source, source_ref) DO NOTHING inserts a spreadsheet session once", async () => {
    const row = { source_ref: "sheet-dedupe", date: "2026-01-04", label: "M", source: "import_xlsx" };
    expect(await twice(row, "(source, source_ref)")).toEqual([1, 0]);
  });

  test("a BackupV1 session stores as-is, keyed by sessionKey, with no revision or timestamps", async () => {
    const s = rough(day(3), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
    const row = { client_key: sessionKey(s), date: s.date, label: s.letter, letter: s.letter, tags: s.tags, source: "import" };
    await insertSession(pgliteDb(pg, "bend_app"), row);
    const { rows } = await pg.query<Row>("select date::text, letter, tags, revision_id, started_at, finished_at from sessions where client_key = $1", [sessionKey(s)]);
    expect(rows).toEqual([{ date: s.date, letter: "B", tags: ["rough-night"], revision_id: null, started_at: null, finished_at: null }]);
  });
});

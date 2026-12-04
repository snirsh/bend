import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import type { LoggedSession } from "../../src/engine/types.ts";
import { parseBackup, sessionKey } from "../../src/app/backup.ts";
import { backup, TABLES, type Backup } from "../../scripts/backup.ts";
import { migratedPglite, pgliteDb } from "../db/harness.ts";
import { day, ex, rough, same, session, sets } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const AT = "2026-12-04T10:00:00.000Z";
const TODAY = day(30);

const history: LoggedSession[] = [
  session(day(0), "A", [ex(ids.bench, sets([60, 10, 2], [62.5, 8, 1])), ex(ids.row, same(2, 50, 12, 1))]),
  rough(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))]),
  session(day(4), "C", [ex(ids.curl, same(2, 20, 12, 0))]),
];

/** Inserts an app session and its sets the way the server stores them: label = letter, exercise_name = id. */
const insertSession = async (pg: PGlite, s: LoggedSession, clientKey = sessionKey(s)): Promise<void> => {
  const rows = s.exercises.flatMap((e, i) => e.sets.map((set, j) => ({ exercise_order: i + 1, exercise_id: e.exerciseId, set_no: j + 1, ...set })));
  await pg.query(
    `with s as (
       insert into sessions (client_key, date, label, letter, tags, source) values ($1, $2, $3, $3, $4, 'sync') returning id
     )
     insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
     select s.id, x.exercise_order, x.exercise_id, x.exercise_id, x.set_no, x.weight, x.reps, x.rir
     from s, jsonb_to_recordset($5::jsonb) as x(exercise_order int, exercise_id text, set_no int, weight numeric, reps int, rir int)`,
    [clientKey, s.date, s.letter, s.tags, JSON.stringify(rows)],
  );
};

/** Synthetic rows in every table, including sessions that are not valid LoggedSessions. */
const seed = async (pg: PGlite): Promise<void> => {
  // Inserted out of date order, so the backup's date order is its own.
  for (const s of [history[1]!, history[0]!, history[2]!]) await insertSession(pg, s);
  await pg.exec(`
    insert into exercises (id, name, equipment, category) values ('synthetic-press', 'Synthetic press', 'barbell', 'compound');
    insert into plan_revisions (author, status, reason, plan) values ('app', 'active', 'Synthetic start', '{}');
    insert into checkins (date, sleep_hours, energy) values ('2026-01-02', 8, 3);
    insert into session_notes (author, kind, body) values ('trainer', 'pre', 'Synthetic note');
    insert into trainer_questions (id, body) values ('00000000-0000-4000-8000-000000000001', 'Synthetic question?');
    insert into trainer_answers (question_id, body) values ('00000000-0000-4000-8000-000000000001', 'Synthetic answer');
    insert into profile_facts (key, value, source) values ('synthetic', '"value"', 'test');
    insert into passkey_credentials (credential_id, public_key) values ('synthetic-credential', '\\x0102');
    insert into passkey_counter_events (credential_id, counter) values ('synthetic-credential', 0);
    insert into passkey_revocations (credential_id, reason) values ('synthetic-credential', 'Synthetic loss');

    -- A spreadsheet session: label M, no letter, a set not done and a set with no RIR.
    with s as (
      insert into sessions (source_ref, date, label, recovery, note, source)
      values ('sheet-1', '2026-01-03', 'M', 'Synthetic recovery', 'Synthetic note', 'import_xlsx') returning id
    )
    insert into session_sets (session_id, exercise_order, exercise_name, set_no, weight, reps, done)
    select id, 1, 'Synthetic press', 1, 40, 10, true from s
    union all select id, 1, 'Synthetic press', 2, null, null, false from s;

    -- A spreadsheet session shaped like an app session still stays out of the app's history.
    with s as (
      insert into sessions (source_ref, date, label, letter, source) values ('sheet-2', '2026-01-03', 'A', 'A', 'import_xlsx') returning id
    )
    insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
    select id, 1, 'synthetic-press', 'Synthetic press', 1, 40, 10, 2 from s;

    -- An app session the schema allows but the app's import would reject: one with no sets.
    insert into sessions (client_key, date, label, letter, source) values ('no-sets', '2026-01-03', 'A', 'A', 'sync');
  `);
};

describe("backup of a seeded database", () => {
  let pg: PGlite;
  let result: Backup;
  beforeAll(async () => {
    pg = await migratedPglite();
    await seed(pg);
    result = await backup(pgliteDb(pg, "bend_app"), AT);
  });
  afterAll(() => pg.close());

  test("the file imports into the app as-is, with only the app's valid sessions, in date order", () => {
    expect(parseBackup(JSON.stringify(result), TODAY)).toEqual({
      ok: true,
      backup: { app: "bend", schemaVersion: 1, exportedAt: AT, sessions: history },
    });
  });

  test("each backed-up session's sessionKey is its stored client_key", () => {
    const stored = new Map(result.tables.sessions.map((r) => [r.client_key, r.date]));
    for (const s of result.sessions) expect(stored.get(sessionKey(s))).toBe(s.date);
  });

  test("weights come out as JS numbers", () => {
    expect(result.sessions.flatMap((s) => s.exercises.flatMap((e) => e.sets.map((x) => x.weight)))).toContain(62.5);
  });

  test("every table is dumped with its rows", async () => {
    expect(Object.keys(result.tables).sort()).toEqual([...TABLES].sort());
    for (const table of TABLES) {
      const [count] = (await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows;
      expect({ table, rows: result.tables[table].length }).toEqual({ table, rows: count!.n });
      expect(count!.n).toBeGreaterThan(0);
    }
  });

  test("sessions the app cannot import stay in the table dump only", () => {
    const backedUp = new Set(result.sessions.map(sessionKey));
    const left = result.tables.sessions.filter((r) => !backedUp.has(String(r.client_key)));
    expect(left.map((r) => `${r.source} ${r.label} ${r.client_key ?? r.source_ref}`).sort()).toEqual([
      "import_xlsx A sheet-2",
      "import_xlsx M sheet-1",
      "sync A no-sets",
    ]);
  });
});

test("TABLES is every base table in the schema, so none can be left out of the backup", async () => {
  const pg = await migratedPglite();
  const { rows } = await pg.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  await pg.close();
  expect(rows.map((r) => r.name).sort()).toEqual([...TABLES].sort());
});

describe("the CLI", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "bend-backup-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // No network: every case is refused before the script connects, and the URL points at a closed local port.
  const run = (out: string, env: Record<string, string> = { DATABASE_URL: "postgres://bend:none@127.0.0.1:9/none" }) => {
    const proc = Bun.spawnSync({ cmd: [process.execPath, "scripts/backup.ts", "--out", out], cwd: ROOT, env: { PATH: process.env.PATH ?? "", ...env } });
    return { code: proc.exitCode, stderr: proc.stderr.toString() };
  };

  test("exits 2 without a connection string, and writes nothing", () => {
    const out = join(dir, "no-url.json");
    expect(run(out, {})).toEqual({ code: 2, stderr: expect.stringContaining("BEND_BACKUP_DATABASE_URL") });
    expect(existsSync(out)).toBe(false);
  });

  test.each([
    ["in the repository", () => join(ROOT, "backup.json")],
    ["in a repository folder", () => join(ROOT, "db", "backup.json")],
    ["through a symlink into the repository", () => (symlinkSync(ROOT, join(dir, "repo-link")), join(dir, "repo-link", "backup.json"))],
  ])("refuses an --out %s", (_label, out) => {
    const path = out();
    expect(run(path)).toEqual({ code: 2, stderr: expect.stringContaining("inside the repository") });
    expect(existsSync(path)).toBe(false);
  });

  test("refuses to overwrite an existing file", () => {
    const out = join(dir, "existing.json");
    writeFileSync(out, "earlier backup");
    expect(run(out)).toEqual({ code: 2, stderr: expect.stringContaining("already exists") });
    expect(readFileSync(out, "utf8")).toBe("earlier backup");
  });
});

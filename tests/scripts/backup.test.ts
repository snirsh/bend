import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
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
    insert into passkey_challenge_uses (challenge, credential_id) values ('synthetic-challenge', 'synthetic-credential');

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
    expect(left.map((r) => `${r.source} ${r.label} ${r.client_key ?? r.source_ref}`).sort()).toEqual(["import_xlsx A sheet-2", "import_xlsx M sheet-1"]);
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

  test.each([
    ["as written", ""],
    ["behind a trailing slash", "/"],
  ])("refuses an --out with the name an unfinished backup has, %s, and writes nothing", (_label, suffix) => {
    const out = join(dir, "backup.json.partial-deadbeef");
    expect(run(out + suffix)).toEqual({ code: 2, stderr: expect.stringContaining("under a .partial- name") });
    expect(existsSync(out)).toBe(false);
  });

  test("refuses to overwrite an existing file", () => {
    const out = join(dir, "existing.json");
    writeFileSync(out, "earlier backup");
    expect(run(out)).toEqual({ code: 2, stderr: expect.stringContaining("already exists") });
    expect(readFileSync(out, "utf8")).toBe("earlier backup");
  });

  /** A local stand-in for Neon's HTTP endpoint, on the first free port of ours, that `answer`s each query batch. */
  const localDatabase = async (answer: (request: IncomingMessage, response: ServerResponse) => void) => {
    const { promise: asked, resolve } = Promise.withResolvers<void>();
    const server = createServer((request, response) => {
      resolve();
      answer(request, response);
    });
    const sockets = new Set<Socket>();
    server.on("connection", (socket: Socket) => sockets.add(socket));
    const listen = (port: number) => new Promise<number>((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok(port)));
    let port: number | undefined;
    for (let candidate = 47420; candidate <= 47429 && port === undefined; candidate++) port = await listen(candidate).catch(() => undefined);
    if (port === undefined) throw new Error("no free port in 47420-47429");
    const close = () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((ok) => server.close(() => ok()));
    };
    return { port, asked, close };
  };

  /** An empty database: every query in the batch answers one row whose jsonb (type 3802) `rows` and `sessions` are []. */
  const empty = (request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { queries } = JSON.parse(body) as { queries: unknown[] };
      const result = { fields: ["rows", "sessions"].map((name) => ({ name, dataTypeID: 3802 })), rows: [["[]", "[]"]] };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ results: queries.map(() => result) }));
    });
  };

  // The first preload sends the driver's queries to the URL's own host and port, so they reach the stand-in.
  const backupTo = (out: string, port: number, preloads: readonly string[] = []) =>
    Bun.spawn({
      cmd: [process.execPath, ...["./tests/scripts/local-neon.ts", ...preloads].flatMap((p) => ["--preload", p]), "scripts/backup.ts", "--out", out],
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", BEND_BACKUP_DATABASE_URL: `postgres://bend:none@127.0.0.1:${port}/bend` },
      stdout: "pipe",
      stderr: "ignore",
    });

  test("a finished backup is at --out, readable by its owner only, with no .partial- file left", async () => {
    const db = await localDatabase(empty);
    const folder = mkdtempSync(join(dir, "done-"));
    const out = join(folder, "b.json");
    const code = await backupTo(out, db.port).exited;
    await db.close();
    expect(code).toBe(0);
    expect(readdirSync(folder)).toEqual(["b.json"]);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const text = readFileSync(out, "utf8");
    expect(parseBackup(text, TODAY)).toMatchObject({ ok: true, backup: { sessions: [] } });
    expect(Object.keys(JSON.parse(text).tables).sort()).toEqual([...TABLES].sort());
  });

  // Linking and unlinking change the folder, not the file, so a crash after success could lose the name unless
  // the folder itself is synced first.
  test("it syncs the folder once the backup has its name and the .partial- file is gone, before it reports success", async () => {
    const db = await localDatabase(empty);
    const folder = mkdtempSync(join(dir, "synced-"));
    const cli = backupTo(join(folder, "b.json"), db.port, ["./tests/scripts/log-syncs.ts"]);
    const [code, stdout] = await Promise.all([cli.exited, new Response(cli.stdout).text()]);
    await db.close();
    expect(code).toBe(0);
    expect(stdout.trimEnd().split("\n")).toEqual([
      expect.stringMatching(/^synced a file while the folder held b\.json\.partial-[0-9a-f]{8}$/),
      "synced a folder while the folder held b.json",
      `Wrote 0 app sessions and ${TABLES.length} tables to ${realpathSync(folder)}/b.json`,
    ]);
  });

  test("killed mid-backup, it leaves no file at --out, only its .partial- file", async () => {
    const db = await localDatabase(() => {});
    const folder = mkdtempSync(join(dir, "killed-"));
    const out = join(folder, "b.json");
    const cli = backupTo(out, db.port);
    try {
      expect(await Promise.race([db.asked.then(() => "waiting on the database"), cli.exited.then((code) => `exited ${code}`)])).toBe("waiting on the database");
    } finally {
      cli.kill("SIGKILL");
      await cli.exited;
      await db.close();
    }
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(folder)).toEqual([expect.stringMatching(/^b\.json\.partial-[0-9a-f]{8}$/)]);
  });

  test("when the database hangs up, it fails and leaves no file", async () => {
    const db = await localDatabase((request) => request.socket.destroy());
    const folder = mkdtempSync(join(dir, "failed-"));
    const code = await backupTo(join(folder, "b.json"), db.port).exited;
    await db.close();
    expect(code).not.toBe(0);
    expect(readdirSync(folder)).toEqual([]);
  });
});

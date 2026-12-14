import { describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { toBackup } from "../../src/app/backup.ts";
import type { Db, Query, Row } from "../../server/db.ts";
import { MAX_SHEET_BYTES, MAX_SHEETS } from "../../server/spreadsheet.ts";
import { pgliteDb } from "../db/harness.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";
import { softAuthenticator } from "./authenticator.ts";
import { browser, ENV, NOON, provisioned, register } from "./harness.ts";

const PATH = "/api/sessions/spreadsheet";

const signedIn = async () => {
  const server = await provisioned();
  const tab = server.browser();
  await register(tab, softAuthenticator());
  return { ...server, tab };
};

/** A spreadsheet session as scripts/import-xlsx.ts stores it, inserted as the owner with its sets in one statement. */
const sheetSession = (pg: PGlite, ref: string, date: string, label: string, setRows: string) =>
  pg.exec(`
    with s as (
      insert into sessions (source, source_ref, date, label, letter)
      values ('import_xlsx', '${ref}', '${date}', '${label}', ${["A", "B", "C"].includes(label) ? `'${label}'` : "null"}) returning id
    )
    insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, weight_basis, reps, rir, done)
    select s.id, x.* from s, (values ${setRows}) as x(exercise_order, exercise_id, exercise_name, set_no, weight, weight_basis, reps, rir, done)`);

const gobletRow = `(1, 'goblet-squat', 'Goblet squat', 1, 24::numeric, 'combined', 10, null::int, true)`;

describe("GET /api/sessions/spreadsheet", () => {
  test("signed out it is a 401 that carries no rows", async () => {
    const { pg } = await signedIn();
    await sheetSession(pg, "s1", "2026-11-20", "A", gobletRow);
    const stranger = browser({ env: ENV, db: () => pgliteDb(pg, "bend_app"), now: () => NOON });
    expect(await stranger.get(PATH)).toEqual({ status: 401, body: { error: "not signed in" }, cookies: [] });
  });

  test("is empty with no spreadsheet sessions, and leaves out the app's", async () => {
    const { tab } = await signedIn();
    const synced = toBackup([session(day(320), "A", [ex(ids.bench, same(1, 60, 8, 2))])], "2026-12-04T11:00:00.000Z");
    expect((await tab.post("/api/sessions", synced)).status).toBe(200);
    expect(await tab.get(PATH)).toMatchObject({ status: 200, body: { sessions: [], truncated: false } });
  });

  test("lists each session's exercises and done sets in order, each weight's exact text, and leaves out sets not done or missing a value", async () => {
    const { tab, pg } = await signedIn();
    await sheetSession(pg, "s1", "2026-11-20", "Intro", gobletRow);
    // Rows go in out of order, so only the query orders them.
    await sheetSession(
      pg,
      "s2",
      "2026-11-21",
      "B",
      `(2, 'dumbbell-row', 'Dumbbell row', 2, 22.50::numeric, 'per_hand', 10, null::int, true),
       (1, null, 'Push-up', 1, null::numeric, null::text, 12, null::int, false),
       (2, 'dumbbell-row', 'Dumbbell row', 1, 0.1::numeric, 'per_hand', 12, null::int, true),
       (2, 'dumbbell-row', 'Dumbbell row', 3, 24::numeric, 'per_hand', null::int, null::int, false),
       (3, null, 'Goblet squat', 1, 16.125::numeric, null::text, 8, 2, true),
       (3, null, 'Goblet squat', 2, 16::numeric, null::text, 0, null::int, true),
       (3, null, 'Goblet squat', 3, 20::numeric, null::text, 8, null::int, false)`,
    );
    await sheetSession(pg, "s3", "2026-11-22", "C", `(1, null, 'Push-up', 1, null::numeric, null::text, null::int, null::int, false)`);
    expect((await tab.get(PATH)).body).toEqual({
      sessions: [
        { seq: 1, date: "2026-11-20", letter: null, exercises: [{ exerciseId: "goblet-squat", name: "Goblet squat", sets: [["24", 10]], bases: ["combined"] }] },
        {
          seq: 2,
          date: "2026-11-21",
          letter: "B",
          exercises: [
            {
              exerciseId: "dumbbell-row",
              name: "Dumbbell row",
              sets: [
                ["0.1", 12],
                ["22.50", 10],
              ],
              bases: ["per_hand", "per_hand"],
            },
            {
              exerciseId: null,
              name: "Goblet squat",
              sets: [
                ["16.125", 8],
                ["16", 0],
              ],
              bases: [null, null],
            },
          ],
        },
        { seq: 3, date: "2026-11-22", letter: "C", exercises: [] },
      ],
      truncated: false,
    });
  });

  test(`stops at ${MAX_SHEETS} sessions and says so`, async () => {
    const { tab, pg } = await signedIn();
    const values = Array.from({ length: MAX_SHEETS + 1 }, (_, i) => `('import_xlsx', 's${i}', '2026-01-01', 'A', 'A')`).join(",");
    await pg.exec(`insert into sessions (source, source_ref, date, label, letter) values ${values}`);
    const { body } = await tab.get(PATH);
    expect(body.sessions).toHaveLength(MAX_SHEETS);
    expect(body.sessions[0].seq).toBe(1);
    expect(body.truncated).toBe(true);
  });

  test(`stops before ${MAX_SHEET_BYTES} bytes and says so`, async () => {
    const { tab, pg } = await signedIn();
    // About 60 KB each: one exercise named with 60,000 characters.
    for (let i = 0; i < 20; i++)
      await sheetSession(pg, `s${i}`, "2026-11-20", "A", `(1, null, '${`${i}`.padEnd(60_000, "x")}', 1, 20::numeric, null::text, 8, null::int, true)`);
    const response = await tab.get(PATH);
    expect(JSON.stringify(response.body).length).toBeLessThan(MAX_SHEET_BYTES + 1_000);
    expect(response.body.sessions.length).toBeLessThan(20);
    expect(response.body.truncated).toBe(true);
  });

  test("a first session over the byte cap is not sent at all: the answer is empty and says it stopped short", async () => {
    const { tab, pg } = await signedIn();
    await sheetSession(pg, "huge", "2026-11-20", "A", `(1, null, '${"x".repeat(MAX_SHEET_BYTES + 100_000)}', 1, 20::numeric, null::text, 8, null::int, true)`);
    expect((await tab.get(PATH)).body).toEqual({ sessions: [], truncated: true });
  });

  test("takes no parameters", async () => {
    const { tab } = await signedIn();
    expect(await tab.get(`${PATH}?after=1`)).toMatchObject({ status: 400 });
  });

  test("reads in one read-only snapshot and never writes", async () => {
    const { pg, deps, tab } = await signedIn();
    await sheetSession(pg, "s1", "2026-11-20", "A", gobletRow);
    const statements: string[] = [];
    const snapshots: string[][] = [];
    const real = deps.db;
    const recording = (url: string): Db => {
      const db = real(url);
      return {
        query: (text: string, params?: readonly unknown[]): Promise<Row[]> => {
          statements.push(text);
          return db.query(text, params);
        },
        readOnlySnapshot: (queries: readonly Query[]) => {
          statements.push(...queries.map((q) => q.text));
          snapshots.push(queries.map((q) => q.text));
          return db.readOnlySnapshot(queries);
        },
      };
    };
    const reader = browser({ ...deps, db: recording });
    for (const [name, value] of tab.jar) reader.jar.set(name, value);
    const audit = async () => Number((await pg.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0]!.n);
    const before = await audit();
    expect((await reader.get(PATH)).status).toBe(200);
    expect(snapshots.filter((s) => s.some((text) => text.includes("import_xlsx")))).toHaveLength(1);
    for (const text of statements) expect(text).not.toMatch(/\b(insert|update|delete|truncate|merge|copy|grant|alter|create|drop)\b/i);
    expect(await audit()).toBe(before);
  });
});

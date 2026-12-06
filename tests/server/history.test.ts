import { describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { sessionKey, toBackup } from "../../src/app/backup.ts";
import { exerciseId, type LoggedSession } from "../../src/engine/types.ts";
import type { Db, Query, Row } from "../../server/db.ts";
import { pgliteDb } from "../db/harness.ts";
import { day, ex, rough, same, session, sets } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";
import { softAuthenticator } from "./authenticator.ts";
import { browser, ENV, NOON, provisioned, register, revoke } from "./harness.ts";

const a = session(day(320), "A", [ex(ids.bench, sets([60, 10, 2], [60, 9, 1])), ex(ids.row, same(3, 50, 12, 1))]);
const b = rough(day(322), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
const c = session(day(324), "C", [ex(ids.rdl, same(2, 100, 6, 3))]);
// Same date as c, logged after it, with a weight that is not a whole number.
const a2 = session(day(324), "A", [ex(ids.bench, same(3, 62.5, 8, 2)), ex(ids.bench, sets([0.1 + 0.2, 20, 10]))]);
const history = [a, b, c, a2];

const file = (sessions: readonly LoggedSession[]) => toBackup(sessions, "2026-12-04T11:00:00.000Z");

const signedIn = async () => {
  const server = await provisioned();
  const tab = server.browser();
  const registered = await register(tab, softAuthenticator());
  return { ...server, tab, credentialId: registered.body.credentialId as string };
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

describe("GET /api/sessions", () => {
  test("signed out it is a 401 that carries no rows", async () => {
    const { tab, pg } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const stranger = browser({ env: ENV, db: () => pgliteDb(pg, "bend_app"), now: () => NOON });
    expect(await stranger.get("/api/sessions")).toEqual({ status: 401, body: { error: "not signed in" }, cookies: [] });
  });

  test("with a revoked passkey it is a 401", async () => {
    const { tab, pg, credentialId } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    await revoke(pg, credentialId);
    expect(await tab.get("/api/sessions")).toEqual({ status: 401, body: { error: "not signed in" }, cookies: [] });
  });

  test("is a 503 until the server is provisioned, and opens no database", async () => {
    const opened: string[] = [];
    const env = Object.fromEntries(Object.entries(ENV).filter(([name]) => name !== "DATABASE_URL"));
    const db = (url: string): Db => {
      opened.push(url);
      throw new Error("no database");
    };
    expect(await browser({ env, db, now: () => NOON }).get("/api/sessions")).toMatchObject({ status: 503, body: { error: "not provisioned" } });
    expect(opened).toEqual([]);
  });

  test("is an empty list on an empty database", async () => {
    const { tab } = await signedIn();
    expect(await tab.get("/api/sessions")).toMatchObject({ status: 200, body: { sessions: [], next: null } });
  });

  test("lists synced sessions in the order they were stored, each as its client key", async () => {
    const { tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const { status, body } = await tab.get("/api/sessions");
    expect(status).toBe(200);
    expect(body).toEqual({ sessions: history.map((s, i) => ({ seq: i + 1, source: "sync", key: JSON.parse(sessionKey(s)) })), next: null });
    // As JSON, each key writes back to exactly the text the sync stored.
    expect(body.sessions.map((s: { key: unknown }) => JSON.stringify(s.key))).toEqual(history.map(sessionKey));
  });

  test("pages by seq: after and limit pick the page, and next is the seq to ask after until the last page", async () => {
    const { tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const seqs = async (path: string) => {
      const { status, body } = await tab.get(path);
      expect(status).toBe(200);
      return { seqs: (body.sessions as { seq: number }[]).map((s) => s.seq), next: body.next };
    };
    expect(await seqs("/api/sessions?limit=3")).toEqual({ seqs: [1, 2, 3], next: 3 });
    expect(await seqs("/api/sessions?after=3&limit=3")).toEqual({ seqs: [4], next: null });
    expect(await seqs("/api/sessions?after=2&limit=2")).toEqual({ seqs: [3, 4], next: null });
    expect(await seqs("/api/sessions?after=0&limit=1")).toEqual({ seqs: [1], next: 1 });
    expect(await seqs("/api/sessions?after=4")).toEqual({ seqs: [], next: null });
    expect(await seqs("/api/sessions?after=9007199254740991&limit=200")).toEqual({ seqs: [], next: null });
  });

  test("sends at most 200 sessions a page", async () => {
    const { tab } = await signedIn();
    const many = Array.from({ length: 201 }, (_, i) => session(day(i), "A", [ex(ids.bench, same(1, 40 + i, 8, 2))]));
    expect((await tab.post("/api/sessions", file(many))).status).toBe(200);
    const first = await tab.get("/api/sessions");
    expect(first.body.sessions).toHaveLength(200);
    expect(first.body.next).toBe(200);
    expect(await tab.get("/api/sessions?after=200")).toMatchObject({ body: { sessions: [{ seq: 201 }], next: null } });
  });

  test.each([
    "after=-1",
    "after=1.5",
    "after=abc",
    "after=",
    "after=01",
    "after=9007199254740992",
    "limit=0",
    "limit=201",
    "limit=ten",
    "after=1&after=2",
    "since=1",
    "after=1&limit=5&extra=1",
  ])("?%s is a 400 that carries no rows", async (query) => {
    const { tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const { status, body } = await tab.get(`/api/sessions?${query}`);
    expect(status).toBe(400);
    expect(Object.keys(body)).toEqual(["error"]);
  });

  test("a spreadsheet row comes with no key, in its place in seq order, carrying its sheet", async () => {
    const { tab, pg } = await signedIn();
    await sheetSession(pg, "sheet-1", "2026-11-20", "Intro", `(1, 'goblet-squat', 'Goblet squat', 1, 24::numeric, 'combined', 10, null::int, true)`);
    expect((await tab.post("/api/sessions", file([a]))).status).toBe(200);
    expect((await tab.get("/api/sessions")).body).toEqual({
      sessions: [
        {
          seq: 1,
          source: "import_xlsx",
          key: null,
          sheet: { date: "2026-11-20", letter: null, exercises: [{ exerciseId: "goblet-squat", name: "Goblet squat", sets: [["24", 10]] }] },
        },
        { seq: 2, source: "sync", key: JSON.parse(sessionKey(a)) },
      ],
      next: null,
    });
  });

  test("a sheet lists its exercises and sets in order, keeps each weight's exact text, and leaves out sets not done, with or without weight and reps", async () => {
    const { tab, pg } = await signedIn();
    // Rows go in out of order, so only the query orders them.
    await sheetSession(
      pg,
      "sheet-1",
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
    const [row] = (await tab.get("/api/sessions")).body.sessions;
    expect(row.sheet).toEqual({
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
        },
        {
          exerciseId: null,
          name: "Goblet squat",
          sets: [
            ["16.125", 8],
            ["16", 0],
          ],
        },
      ],
    });
  });

  test("a sheet with no done sets comes with no exercises", async () => {
    const { tab, pg } = await signedIn();
    await sheetSession(pg, "sheet-1", "2026-11-22", "C", `(1, null, 'Push-up', 1, null::numeric, null::text, null::int, null::int, false)`);
    expect((await tab.get("/api/sessions")).body.sessions).toEqual([
      { seq: 1, source: "import_xlsx", key: null, sheet: { date: "2026-11-22", letter: "C", exercises: [] } },
    ]);
  });

  test("sheets count toward the page budget: a page stops near 1 MB of sheets, and the pages together hold every row once", async () => {
    const { tab, pg } = await signedIn();
    // About 60 KB of sheet each: one exercise named with 60,000 characters.
    for (let i = 0; i < 40; i++)
      await sheetSession(pg, `s${i}`, "2026-11-20", "A", `(1, null, '${`${i}`.padEnd(60_000, "x")}', 1, 20::numeric, null::text, 8, null::int, true)`);
    const seen: number[] = [];
    let after = 0;
    for (let pages = 0; pages < 20; pages++) {
      const response = await tab.get(`/api/sessions?after=${after}&limit=200`);
      expect(response.body.sessions.length).toBeGreaterThan(0);
      expect(JSON.stringify(response.body).length).toBeLessThan(1_100_000);
      seen.push(...response.body.sessions.map((s: { seq: number }) => s.seq));
      if (response.body.next === null) break;
      after = response.body.next;
    }
    expect(seen).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect((await tab.get("/api/sessions?limit=200")).body.sessions.length).toBeLessThan(40);
  });

  test("every session POST took comes back as its exact key: a very long id, 201 sets, a 1e-301 kg weight", async () => {
    const { tab } = await signedIn();
    const odd = [
      session(day(326), "A", [ex(exerciseId("x".repeat(5000)), same(200, 50, 10, 2)), ex(ids.bench, same(1, 60, 8, 2))]),
      session(day(327), "B", [ex(ids.squat, same(201, 80, 8, 2))]),
      session(day(328), "C", [ex(ids.rdl, same(1, 1e-301, 6, 3)), ex(ids.calf, same(1, 1e301, 10, 2))]),
    ];
    expect((await tab.post("/api/sessions", file(odd))).status).toBe(200);
    expect((await tab.get("/api/sessions")).body.sessions.map((s: { key: unknown }) => JSON.stringify(s.key))).toEqual(odd.map(sessionKey));
  });

  test("a page stops near 1 MB of keys, and the pages together hold every session once", async () => {
    const { tab } = await signedIn();
    // About 40 KB of key each: an id of 40,000 characters.
    const big = Array.from({ length: 60 }, (_, i) => session(day(i), "A", [ex(exerciseId(`${i}`.padEnd(40_000, "x")), same(1, 60, 8, 2))]));
    expect((await tab.post("/api/sessions", file(big))).status).toBe(200);
    const seen: number[] = [];
    let after = 0;
    for (let pages = 0; pages < 20; pages++) {
      const response = await tab.get(`/api/sessions?after=${after}&limit=200`);
      expect(response.status).toBe(200);
      expect(response.body.sessions.length).toBeGreaterThan(0);
      expect(JSON.stringify(response.body).length).toBeLessThan(1_100_000);
      seen.push(...response.body.sessions.map((s: { seq: number }) => s.seq));
      if (response.body.next === null) break;
      after = response.body.next;
    }
    expect(seen).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect((await tab.get("/api/sessions?limit=200")).body.sessions.length).toBeLessThan(60);
  });

  test("a key full of characters JSON escapes comes back near its own size, not doubled", async () => {
    const { tab } = await signedIn();
    const quoted = session(day(1), "A", [ex(exerciseId('"\\'.repeat(50_000)), same(1, 60, 8, 2))]);
    expect((await tab.post("/api/sessions", file([quoted]))).status).toBe(200);
    const { body } = await tab.get("/api/sessions");
    expect(JSON.stringify(body.sessions[0].key)).toBe(sessionKey(quoted));
    expect(JSON.stringify(body).length).toBeLessThan(sessionKey(quoted).length + 200);
  });

  test("several spreadsheet rows in a row share a page", async () => {
    const { tab, pg } = await signedIn();
    for (const ref of ["s1", "s2", "s3"])
      await sheetSession(pg, ref, "2026-11-20", "A", `(1, 'leg-press', 'Leg press', 1, 100::numeric, null::text, 10, null::int, true)`);
    expect((await tab.post("/api/sessions", file([a]))).status).toBe(200);
    expect((await tab.get("/api/sessions?limit=200")).body.sessions.map((s: { seq: number }) => s.seq)).toEqual([1, 2, 3, 4]);
  });

  test("a key that is not JSON, which only a row written by hand can have, comes as null and the read goes on", async () => {
    const { tab, pg } = await signedIn();
    await pg.exec(`
      with s as (insert into sessions (client_key, date, label, letter, source) values ('not json', '2026-11-20', 'A', 'A', 'app') returning id)
      insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir) select id, 1, 'bench', 'bench', 1, 60, 8, 2 from s`);
    expect((await tab.post("/api/sessions", file([a]))).status).toBe(200);
    expect((await tab.get("/api/sessions")).body).toEqual({
      sessions: [
        { seq: 1, source: "app", key: null },
        { seq: 2, source: "sync", key: JSON.parse(sessionKey(a)) },
      ],
      next: null,
    });
  });

  test("a key over the page budget comes alone, whole, and the next page goes on", async () => {
    const { tab } = await signedIn();
    const huge = session(day(1), "A", [ex(exerciseId("x".repeat(1_100_000)), same(1, 60, 8, 2))]);
    expect((await tab.post("/api/sessions", file([huge, b]))).status).toBe(200);
    const first = await tab.get("/api/sessions?limit=200");
    expect(first.body).toEqual({ sessions: [{ seq: 1, source: "sync", key: JSON.parse(sessionKey(huge)) }], next: 1 });
    expect((await tab.get("/api/sessions?after=1")).body).toEqual({ sessions: [{ seq: 2, source: "sync", key: JSON.parse(sessionKey(b)) }], next: null });
  });

  test("reads in one read-only snapshot and never writes", async () => {
    const { pg, deps, tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const statements: string[] = [];
    const queried: string[] = [];
    const snapshots: string[][] = [];
    const real = deps.db;
    const recording = (url: string): Db => {
      const db = real(url);
      return {
        query: (text: string, params?: readonly unknown[]): Promise<Row[]> => {
          statements.push(text);
          queried.push(text);
          return db.query(text, params);
        },
        readOnlySnapshot: (queries: readonly Query[]) => {
          statements.push(...queries.map((q) => q.text));
          snapshots.push(queries.map((q) => q.text));
          return db.readOnlySnapshot(queries);
        },
      };
    };
    const reader = { ...deps, db: recording };
    const tabOf = browser(reader);
    for (const [name, value] of tab.jar) tabOf.jar.set(name, value);
    const audit = async () => Number((await pg.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0]!.n);
    const before = await audit();
    expect((await tabOf.get("/api/sessions")).status).toBe(200);
    // The page is read in exactly one read-only snapshot. The only plain query is the sign-in check.
    const readsSessions = (text: string) => /from sessions where seq >/.test(text);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.filter(readsSessions)).toHaveLength(1);
    expect(queried.filter(readsSessions)).toEqual([]);
    for (const text of statements) expect(text).not.toMatch(/\b(insert|update|delete|truncate|merge|copy|grant|alter|create|drop)\b/i);
    expect(await audit()).toBe(before);
  });

  test("works for a bend_app that can only read", async () => {
    const { pg, tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    await pg.exec("revoke insert on all tables in schema public from bend_app");
    const { status, body } = await tab.get("/api/sessions");
    expect(status).toBe(200);
    expect(body.sessions).toHaveLength(history.length);
  });
});

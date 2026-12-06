import { describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { toBackup } from "../../src/app/backup.ts";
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

/** Every set an app session stores: done, with an id, weight, reps and RIR, and no weight basis. Weights read back as text. */
const appSets = (s: LoggedSession) =>
  s.exercises.flatMap((e, i) =>
    e.sets.map((set, j) => ({
      exerciseOrder: i + 1,
      exerciseId: e.exerciseId,
      exerciseName: e.exerciseId,
      setNo: j + 1,
      weightBasis: null,
      done: true,
      ...set,
      weight: String(set.weight),
    })),
  );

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

  test("lists synced sessions in the order they were stored, each with its sets as stored", async () => {
    const { tab } = await signedIn();
    expect((await tab.post("/api/sessions", file(history))).status).toBe(200);
    const { status, body } = await tab.get("/api/sessions");
    expect(status).toBe(200);
    expect(body).toEqual({
      sessions: history.map((s, i) => ({ seq: i + 1, date: s.date, label: s.letter, letter: s.letter, source: "sync", tags: s.tags, sets: appSets(s) })),
      next: null,
    });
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

  test("spreadsheet rows come back as stored: no letter, no RIR, sets not done, no exercise id and a weight basis", async () => {
    const { tab, pg } = await signedIn();
    await sheetSession(
      pg,
      "sheet-1",
      "2026-11-20",
      "Intro",
      `(1, 'goblet-squat', 'Goblet squat', 1, 24::numeric, 'combined', 10, null::int, true),
       (1, 'goblet-squat', 'Goblet squat', 2, null, null, null, null, false),
       (2, null, 'Synthetic carry', 1, 30, null, 12, null, true)`,
    );
    await sheetSession(pg, "sheet-2", "2026-11-22", "B", `(1, 'leg-press', 'Leg press', 1, 120::numeric, null, 10, null::int, true)`);
    const { body } = await tab.get("/api/sessions");
    expect(body).toEqual({
      sessions: [
        {
          seq: 1,
          date: "2026-11-20",
          label: "Intro",
          letter: null,
          source: "import_xlsx",
          tags: [],
          sets: [
            {
              exerciseOrder: 1,
              exerciseId: "goblet-squat",
              exerciseName: "Goblet squat",
              setNo: 1,
              weight: "24",
              weightBasis: "combined",
              reps: 10,
              rir: null,
              done: true,
            },
            { exerciseOrder: 1, exerciseId: "goblet-squat", exerciseName: "Goblet squat", setNo: 2, weight: null, weightBasis: null, reps: null, rir: null, done: false },
            { exerciseOrder: 2, exerciseId: null, exerciseName: "Synthetic carry", setNo: 1, weight: "30", weightBasis: null, reps: 12, rir: null, done: true },
          ],
        },
        {
          seq: 2,
          date: "2026-11-22",
          label: "B",
          letter: "B",
          source: "import_xlsx",
          tags: [],
          sets: [{ exerciseOrder: 1, exerciseId: "leg-press", exerciseName: "Leg press", setNo: 1, weight: "120", weightBasis: null, reps: 10, rir: null, done: true }],
        },
      ],
      next: null,
    });
  });

  test("a spreadsheet session past a bound is sent with no sets; an app session is sent whole; weights read back exactly", async () => {
    const { tab, pg } = await signedIn();
    const long = "x".repeat(5000);
    const set = (order: number, id: string, weight: string) => `(${order}, '${id}', '${id}', 1, ${weight}::numeric, null::text, 10, null::int, true)`;
    await sheetSession(pg, "huge", "2026-11-20", "A", `${set(1, "leg-press", "1e400")}, ${set(2, "goblet-squat", "24")}`);
    await sheetSession(pg, "tiny", "2026-11-20", "A", `${set(1, "leg-press", "1e-400")}, ${set(2, "goblet-squat", "24")}`);
    await sheetSession(
      pg,
      "many",
      "2026-11-21",
      "B",
      Array.from({ length: 201 }, (_, i) => `(1, 'leg-press', 'Leg press', ${i + 1}, 100::numeric, null::text, 10, null::int, true)`).join(", "),
    );
    await sheetSession(pg, "named", "2026-11-22", "C", `(1, 'leg-press', '${long}', 1, 100::numeric, null::text, 10, null::int, true)`);
    // A synced session with an id far past any catalog id, beside an ordinary one: POST accepts it, so it reads back whole.
    const odd = session(day(326), "A", [ex(exerciseId(long), same(1, 50, 10, 2)), ex(ids.bench, same(1, 60, 8, 2))]);
    expect((await tab.post("/api/sessions", file([odd]))).status).toBe(200);

    const { status, body } = await tab.get("/api/sessions");
    expect(status).toBe(200);
    expect(body.sessions.map((s: { seq: number; sets: unknown }) => [s.seq, s.sets === null])).toEqual([
      [1, false],
      [2, false],
      [3, true],
      [4, false],
      [5, false],
    ]);
    // Weights no float holds come back as their exact text, for the app to judge, and cannot fail the reply.
    expect(body.sessions[0].sets[0].weight).toBe(`1${"0".repeat(400)}`);
    expect(body.sessions[1].sets[0].weight).toBe(`0.${"0".repeat(399)}1`);
    expect(body.sessions[3].sets).toEqual([
      { exerciseOrder: 1, exerciseId: "leg-press", exerciseName: "x".repeat(200), setNo: 1, weight: "100", weightBasis: null, reps: 10, rir: null, done: true },
    ]);
    expect(body.sessions[4]).toEqual({
      seq: 5,
      date: odd.date,
      label: "A",
      letter: "A",
      source: "sync",
      tags: [],
      // The id comes back whole; only the name, which no key holds, is shortened.
      sets: appSets(odd).map((set) => ({ ...set, exerciseName: set.exerciseName.slice(0, 200) })),
    });
  });

  test("a session with more than 10 tags is sent with no sets and no tags", async () => {
    const { tab, pg } = await signedIn();
    for (const [ref, count] of [
      ["ten", 10],
      ["eleven", 11],
    ] as const) {
      await pg.exec(`
        with s as (
          insert into sessions (source, source_ref, date, label, letter, tags)
          values ('import_xlsx', '${ref}', '2026-11-20', 'A', 'A', array_fill('rough-night'::text, array[${count}])) returning id
        )
        insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, done)
        select s.id, 1, 'leg-press', 'Leg press', 1, 100, 10, true from s`);
    }
    const { body } = await tab.get("/api/sessions");
    expect(body.sessions.map((s: { tags: string[]; sets: unknown[] | null }) => [s.tags.length, s.sets === null])).toEqual([
      [10, false],
      [0, true],
    ]);
  });

  test("a session too big to send whole is a marker the app moves past, and the next session still comes", async () => {
    const { tab } = await signedIn();
    // About 5 KB a set as read back, but small to post: the long id is sent once.
    const huge = session(day(320), "A", [ex(exerciseId("x".repeat(5000)), same(200, 50, 10, 2))]);
    expect((await tab.post("/api/sessions", file([huge, b]))).status).toBe(200);
    const first = await tab.get("/api/sessions?limit=1");
    expect(first.body).toEqual({
      sessions: [{ seq: 1, date: huge.date, label: "A", letter: "A", source: "sync", tags: [], sets: null, tooLarge: true }],
      next: 1,
    });
    expect((await tab.get("/api/sessions?after=1")).body.sessions).toMatchObject([{ seq: 2, letter: "B" }]);
  });

  test("a page stops near 1 MB, always holds one session, and the pages together hold every session once", async () => {
    const { tab, pg } = await signedIn();
    const name = "n".repeat(200);
    await pg.exec(`
      do $$
      declare
        i int;
      begin
        for i in 1..60 loop
          with s as (insert into sessions (source, source_ref, date, label, letter) values ('import_xlsx', 'big-' || i, '2026-11-20', 'A', 'A') returning id)
          insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, done)
          select s.id, n, 'leg-press', '${name}', 1, 100, 10, true from s, generate_series(1, 150) n;
        end loop;
      end
      $$`);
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

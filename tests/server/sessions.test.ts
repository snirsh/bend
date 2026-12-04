import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { parseBackup, sessionKey, toBackup } from "../../src/app/backup.ts";
import { calendarDate } from "../../src/engine/dates.ts";
import { exerciseId, type LoggedSession, type SessionLetter, type SessionTag } from "../../src/engine/types.ts";
import { day, ex, rough, same, session, sets } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";
import { softAuthenticator } from "./authenticator.ts";
import { provisioned, register } from "./harness.ts";

const a = session(day(320), "A", [ex(ids.bench, sets([60, 10, 2], [60, 9, 1])), ex(ids.row, same(3, 50, 12, 1))]);
const b = rough(day(322), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
// Two sessions on one date: the engine keeps their order, so the server must too.
const c = session(day(324), "C", [ex(ids.rdl, same(2, 100, 6, 3))]);
const a2 = session(day(324), "A", [ex(ids.bench, same(3, 62.5, 8, 2))]);
const history = [a, b, c, a2];

const file = (sessions: readonly LoggedSession[]) => toBackup(sessions, "2026-12-04T11:00:00.000Z");

type StoredSet = {
  session_id: string;
  exercise_order: number;
  exercise_id: string;
  exercise_name: string;
  set_no: number;
  weight: number;
  reps: number;
  rir: number;
  done: boolean;
  weight_basis: string | null;
};

/** Everything the sessions tables hold, rebuilt into the app's shape plus the columns the app does not see. */
const stored = async (pg: PGlite) => {
  const rows = (
    await pg.query<{ id: string; client_key: string; date: string; label: string; letter: string; tags: string[]; source: string }>(
      "select id, client_key, date::text as date, label, letter, tags, source from sessions order by date, seq",
    )
  ).rows;
  const setRows = (
    await pg.query<StoredSet>(
      "select session_id, exercise_order, exercise_id, exercise_name, set_no, weight::float8 as weight, reps, rir, done, weight_basis from session_sets order by exercise_order, set_no",
    )
  ).rows;
  return rows.map(({ id, ...row }) => {
    const own = setRows.filter((s) => s.session_id === id);
    const orders = [...new Set(own.map((s) => s.exercise_order))];
    const logged: LoggedSession = {
      date: calendarDate(row.date),
      letter: row.letter as SessionLetter,
      exercises: orders.map((o) => {
        const of = own.filter((s) => s.exercise_order === o);
        return { exerciseId: exerciseId(of[0]!.exercise_id), sets: of.map(({ weight, reps, rir }) => ({ weight, reps, rir })) };
      }),
      tags: row.tags as SessionTag[],
    };
    const sets = own.map(({ exercise_order, set_no, exercise_id, exercise_name, done, weight_basis }) => ({
      exercise_order,
      set_no,
      exercise_id,
      exercise_name,
      done,
      weight_basis,
    }));
    return { ...row, sets, logged };
  });
};

const signedIn = async () => {
  const server = await provisioned();
  const tab = server.browser();
  await register(tab, softAuthenticator());
  return { ...server, tab };
};

describe("POST /api/sessions", () => {
  test("is 401 without a session and stores nothing", async () => {
    const { browser, pg } = await provisioned();
    expect((await browser().post("/api/sessions", file(history))).status).toBe(401);
    expect(await stored(pg)).toEqual([]);
  });

  test("stores every session and set, keyed by sessionKey, and reads back as the same history", async () => {
    const { tab, pg } = await signedIn();
    expect(await tab.post("/api/sessions", file(history))).toMatchObject({ status: 200, body: { inserted: 4, duplicates: 0 } });
    const rows = await stored(pg);
    expect(rows.map((r) => r.logged)).toEqual(history);
    expect(rows.map(({ client_key, label, letter, source }) => ({ client_key, label, letter, source }))).toEqual(
      history.map((s) => ({ client_key: sessionKey(s), label: s.letter, letter: s.letter, source: "sync" })),
    );
    expect(rows[0]!.sets).toEqual([
      { exercise_order: 1, set_no: 1, exercise_id: "bench", exercise_name: "bench", done: true, weight_basis: null },
      { exercise_order: 1, set_no: 2, exercise_id: "bench", exercise_name: "bench", done: true, weight_basis: null },
      { exercise_order: 2, set_no: 1, exercise_id: "row", exercise_name: "row", done: true, weight_basis: null },
      { exercise_order: 2, set_no: 2, exercise_id: "row", exercise_name: "row", done: true, weight_basis: null },
      { exercise_order: 2, set_no: 3, exercise_id: "row", exercise_name: "row", done: true, weight_basis: null },
    ]);
  });

  test("posting the same history again inserts nothing", async () => {
    const { tab, pg } = await signedIn();
    await tab.post("/api/sessions", file(history));
    expect(await tab.post("/api/sessions", file(history))).toMatchObject({ status: 200, body: { inserted: 0, duplicates: 4 } });
    expect((await stored(pg)).map((r) => r.logged)).toEqual(history);
  });

  test("an overlapping sync inserts only the new session", async () => {
    const { tab, pg } = await signedIn();
    await tab.post("/api/sessions", file([a, b]));
    expect(await tab.post("/api/sessions", file([a, b, c]))).toMatchObject({ body: { inserted: 1, duplicates: 2 } });
    expect((await stored(pg)).map((r) => r.logged)).toEqual([a, b, c]);
  });

  test("two same-date sessions in one request are stored in request order", async () => {
    const { tab, pg } = await signedIn();
    // C before A on one date: request order, which neither the letters nor the keys sort into.
    await tab.post("/api/sessions", file([c, a2]));
    expect((await pg.query("select client_key from sessions order by seq")).rows).toEqual([{ client_key: sessionKey(c) }, { client_key: sessionKey(a2) }]);
  });

  test("a session repeated within one file is stored once", async () => {
    const { tab, pg } = await signedIn();
    expect(await tab.post("/api/sessions", file([a, b, a]))).toMatchObject({ body: { inserted: 2, duplicates: 1 } });
    expect((await stored(pg)).map((r) => r.logged)).toEqual([a, b]);
  });

  test("an empty history is fine", async () => {
    const { tab } = await signedIn();
    expect(await tab.post("/api/sessions", file([]))).toMatchObject({ status: 200, body: { inserted: 0, duplicates: 0 } });
  });

  test.each([
    ["weight 0", { weight: 0, reps: 8, rir: 2 }],
    ["fractional reps", { weight: 60, reps: 1.5, rir: 2 }],
    ["rir 11", { weight: 60, reps: 8, rir: 11 }],
    ["negative rir", { weight: 60, reps: 8, rir: -1 }],
  ])("a file with one engine-invalid set (%s) is a 400 with parseBackup's reason and stores nothing", async (_, bad) => {
    const { tab, pg } = await signedIn();
    const text = JSON.stringify(file([a, session(day(323), "C", [ex(ids.rdl, [bad])])]));
    const reply = await tab.post("/api/sessions", text);
    const expected = parseBackup(text, calendarDate("2026-12-05"));
    expect(expected.ok).toBe(false);
    expect(reply).toMatchObject({ status: 400, body: { error: expected.ok ? null : expected.error } });
    expect(await stored(pg)).toEqual([]);
  });

  // parseBackup accepts these, but Postgres cannot store them: integer columns stop at 2^31 - 1, and text cannot hold U+0000 or a lone surrogate.
  test.each([
    ["reps above 2^31 - 1", ex(ids.rdl, [{ weight: 100, reps: 2 ** 31, rir: 3 }]), `exercise "rdl", set 1: reps must be at most 2147483647, got 2147483648`],
    ["an exerciseId with U+0000", ex(exerciseId("rdl\u0000"), same(1, 100, 6, 3)), "exercise 1: exerciseId has a character the database cannot store"],
    ["an exerciseId with a lone surrogate", ex(exerciseId("rdl\ud800"), same(1, 100, 6, 3)), "exercise 1: exerciseId has a character the database cannot store"],
  ])("a file whose session has %s is a 400 naming the session, and stores nothing", async (_, bad, error) => {
    const { tab, pg } = await signedIn();
    const text = JSON.stringify(file([a, session(day(323), "C", [bad])]));
    expect(parseBackup(text, calendarDate("2026-12-05")).ok).toBe(true);
    expect(await tab.post("/api/sessions", text)).toMatchObject({ status: 400, body: { error: `session 2 (${day(323)}), ${error}` } });
    expect(await stored(pg)).toEqual([]);
  });

  test("a session with a 12000-character exercise id syncs, and syncs once", async () => {
    const { tab, pg } = await signedIn();
    // Random, so the database cannot compress it below what one index entry may hold.
    const long = session(day(323), "C", [ex(exerciseId(randomBytes(9000).toString("base64url")), same(1, 100, 6, 3))]);
    expect(await tab.post("/api/sessions", file([long]))).toMatchObject({ status: 200, body: { inserted: 1, duplicates: 0 } });
    expect(await tab.post("/api/sessions", file([long]))).toMatchObject({ status: 200, body: { inserted: 0, duplicates: 1 } });
    expect((await stored(pg)).map((r) => r.logged)).toEqual([long]);
  });

  test("reps of 2^31 - 1 still store", async () => {
    const { tab, pg } = await signedIn();
    const most = session(day(323), "C", [ex(ids.rdl, [{ weight: 100, reps: 2 ** 31 - 1, rir: 3 }])]);
    expect(await tab.post("/api/sessions", file([most]))).toMatchObject({ status: 200, body: { inserted: 1 } });
    expect((await stored(pg)).map((r) => r.logged)).toEqual([most]);
  });

  test("a body that is not a bend backup is a 400", async () => {
    const { tab } = await signedIn();
    expect(await tab.post("/api/sessions", "not json")).toMatchObject({ status: 400, body: { error: "Not a bend backup: the file is not valid JSON" } });
    expect((await tab.post("/api/sessions", { app: "other" })).status).toBe(400);
  });

  test("today is the date in UTC+14, so a lifter ahead of UTC can log their today", async () => {
    // At 12:00 UTC on 2026-12-04 it is already 2026-12-05 in UTC+14, and not yet 2026-12-06 anywhere.
    const { tab, clock } = await signedIn();
    const at = (date: string) => file([session(calendarDate(date), "A", [ex(ids.bench, same(1, 60, 8, 2))])]);
    expect((await tab.post("/api/sessions", at("2026-12-05"))).status).toBe(200);
    expect((await tab.post("/api/sessions", at("2026-12-06"))).status).toBe(400);
    clock.now = new Date("2026-12-04T09:59:59Z");
    const next = file([session(calendarDate("2026-12-05"), "B", [ex(ids.bench, same(1, 60, 8, 2))])]);
    expect((await tab.post("/api/sessions", next)).status).toBe(400);
  });
});

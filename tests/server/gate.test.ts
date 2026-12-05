import { describe, expect, jest, spyOn, test } from "bun:test";
import { handle, type Deps } from "../../server/app.ts";
import type { Db } from "../../server/db.ts";
import { migratedPglite, pgliteDb } from "../db/harness.ts";
import { browser, ENV, NOON, ORIGIN, provisioned } from "./harness.ts";

const ROUTES = [
  ["POST", "/api/auth/register/options"],
  ["POST", "/api/auth/register/verify"],
  ["POST", "/api/auth/login/options"],
  ["POST", "/api/auth/login/verify"],
  ["POST", "/api/auth/logout"],
  ["GET", "/api/auth/status"],
  ["GET", "/api/me"],
  ["POST", "/api/sessions"],
  ["GET", "/api/trainer/feed"],
  ["POST", "/api/trainer/answers"],
  ["GET", "/api/progress"],
] as const;

/** A Db factory that counts connections and fails every query. */
const unreachable = (message = "connect ECONNREFUSED 10.0.0.1:5432 password=hunter2") => {
  const opened: string[] = [];
  const db = (url: string): Db => {
    opened.push(url);
    const fail = () => Promise.reject(new Error(message));
    return { query: fail, readOnlySnapshot: fail };
  };
  return { db, opened };
};

const withEnv = (env: Record<string, string>, db = unreachable().db): Deps => ({ env, db, now: () => NOON });

const without = (...names: (keyof typeof ENV)[]) => Object.fromEntries(Object.entries(ENV).filter(([name]) => !names.includes(name as keyof typeof ENV)));

describe("the 503 gate", () => {
  test.each([
    ["no env at all", {}],
    ["no DATABASE_URL", without("DATABASE_URL")],
    ["no BEND_RP_ID", without("BEND_RP_ID")],
    ["no BEND_ORIGIN", without("BEND_ORIGIN")],
    ["a BEND_ORIGIN that is not a URL", { ...ENV, BEND_ORIGIN: "bend.test" }],
    // Its origin is the string "null", which a request sent with `Origin: null` would match.
    ["a BEND_ORIGIN that is not http or https", { ...ENV, BEND_ORIGIN: "foo:x" }],
    ["a BEND_ORIGIN on file:", { ...ENV, BEND_ORIGIN: "file:///srv/bend" }],
    ["no BEND_SESSION_SECRET", without("BEND_SESSION_SECRET")],
    ["a BEND_SESSION_SECRET under 32 characters", { ...ENV, BEND_SESSION_SECRET: "x".repeat(31) }],
    ["no BEND_SETUP_TOKEN", without("BEND_SETUP_TOKEN")],
    ["a BEND_SETUP_TOKEN under 16 characters", { ...ENV, BEND_SETUP_TOKEN: "x".repeat(15) }],
  ])("with %s, every route but health answers 503 and opens no database", async (_, env) => {
    const { db, opened } = unreachable();
    const tab = browser(withEnv(env, db));
    for (const [method, path] of ROUTES) {
      const reply = await tab.call(method, path, { headers: { "x-bend-setup-token": ENV.BEND_SETUP_TOKEN } });
      expect({ path, status: reply.status, body: reply.body }).toEqual({ path, status: 503, body: { error: "not provisioned" } });
    }
    expect(opened).toEqual([]);
  });

  test("the minimum lengths are enough", async () => {
    const { browser: tab } = await provisioned({ ...ENV, BEND_SESSION_SECRET: "x".repeat(32), BEND_SETUP_TOKEN: "y".repeat(16) });
    expect((await tab().get("/api/me")).status).toBe(401);
  });
});

describe("health", () => {
  test("is unprovisioned without DATABASE_URL, whatever else is set, and opens no database", async () => {
    const { db, opened } = unreachable();
    for (const env of [{}, without("DATABASE_URL")]) {
      expect(await browser(withEnv(env, db)).get("/api/health")).toMatchObject({ status: 200, body: { db: "unprovisioned" } });
    }
    expect(opened).toEqual([]);
  });

  test("is ok as bend_app with only its grants, even before auth is configured", async () => {
    const { deps } = await provisioned({ DATABASE_URL: ENV.DATABASE_URL });
    expect(await browser(deps).get("/api/health")).toMatchObject({ status: 200, body: { db: "ok" } });
  });

  test("is ok as bend_app with INSERT on only some columns of a table", async () => {
    const { pg, deps } = await provisioned({ DATABASE_URL: ENV.DATABASE_URL });
    await pg.exec("grant insert (body) on session_notes to bend_app");
    expect(await browser(deps).get("/api/health")).toMatchObject({ status: 200, body: { db: "ok" } });
  });

  // A DATABASE_URL for the wrong role would run the API with more than INSERT and SELECT.
  test.each([
    ["the owner", undefined, "", 'GET /api/health: connected as "postgres", not bend_app'],
    ["bend_trainer", "bend_trainer", "", 'GET /api/health: connected as "bend_trainer", not bend_app'],
    ["bend_app with UPDATE on a table", "bend_app", "grant update on checkins to bend_app", "GET /api/health: bend_app has a table it can update, delete or truncate"],
    [
      "bend_app with UPDATE on one column",
      "bend_app",
      "grant update (note) on sessions to bend_app",
      "GET /api/health: bend_app has a table it can update, delete or truncate",
    ],
    [
      "bend_app with TRUNCATE on a table",
      "bend_app",
      "grant truncate on audit_log to bend_app",
      "GET /api/health: bend_app has a table it can update, delete or truncate",
    ],
  ] as const)("is error when connected as %s, and logs only the role", async (_, role, grant, line) => {
    const pg = await migratedPglite();
    await pg.exec(grant);
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await browser(withEnv(ENV, () => pgliteDb(pg, role))).get("/api/health")).toMatchObject({ status: 200, body: { db: "error" } });
      expect(log.mock.calls).toEqual([[line]]);
    } finally {
      log.mockRestore();
      await pg.close();
    }
  });

  test("is error when the database fails, without its message", async () => {
    const reply = await browser(withEnv(ENV)).get("/api/health");
    expect(reply).toMatchObject({ status: 200, body: { db: "error" } });
    expect(JSON.stringify(reply.body)).not.toContain("hunter2");
  });

  test("is error when the database has not answered within 3 seconds, well inside Vercel's 10", async () => {
    const stalled = (): Db => ({ query: () => new Promise(() => {}), readOnlySnapshot: () => new Promise(() => {}) });
    jest.useFakeTimers();
    try {
      const reply = browser(withEnv(ENV, stalled)).get("/api/health");
      jest.advanceTimersByTime(3_000);
      expect(await reply).toMatchObject({ status: 200, body: { db: "error" } });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("every response", () => {
  test("is JSON and never cached, unknown routes included", async () => {
    const { deps } = await provisioned();
    for (const [method, path] of [
      ["GET", "/api/health"],
      ["GET", "/api/me"],
      ["GET", "/api/nope"],
      ["POST", "/api/health"],
      ["POST", "/api/auth/logout"],
    ] as const) {
      const response = await handle(
        new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, "content-type": "application/json" }, body: method === "POST" ? "{}" : null }),
        deps,
      );
      expect([path, response.headers.get("content-type"), response.headers.get("cache-control")]).toEqual([path, "application/json", "no-store"]);
    }
  });

  test("an unknown route is 404", async () => {
    const tab = browser(withEnv({}));
    expect((await tab.get("/api/nope")).status).toBe(404);
    expect((await tab.post("/api/health")).status).toBe(404);
  });

  test("a database failure inside a route is a 500 without its message, in the reply or the log", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const reply = await browser(withEnv(ENV)).post("/api/auth/login/options");
      expect(reply).toEqual({ status: 500, body: { error: "internal error" }, cookies: [] });
      expect(log.mock.calls).toEqual([["POST /api/auth/login/options failed: Error"]]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("POSTs need the site's Origin and JSON", () => {
  test.each([
    ["another origin", { origin: "https://evil.test" }, 403],
    ["the origin with a path", { origin: `${ORIGIN}/` }, 403],
    ["no origin", { origin: "" }, 403],
    ["a form content type", { "content-type": "application/x-www-form-urlencoded" }, 415],
    ["plain text", { "content-type": "text/plain" }, 415],
  ])("%s is refused before any database work", async (_, headers, status) => {
    const { db, opened } = unreachable();
    const tab = browser(withEnv(ENV, db));
    for (const [, path] of ROUTES.filter(([method]) => method === "POST")) {
      const reply = await tab.post(path, {}, { "x-bend-setup-token": ENV.BEND_SETUP_TOKEN, ...headers });
      expect([path, reply.status]).toEqual([path, status]);
    }
    expect(opened).toEqual([]);
  });

  test("JSON with a charset is accepted", async () => {
    const { browser: tab } = await provisioned();
    expect((await tab().post("/api/auth/logout", {}, { "content-type": "application/json; charset=utf-8" })).status).toBe(200);
  });
});

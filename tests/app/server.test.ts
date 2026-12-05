import { afterEach, describe, expect, test } from "bun:test";
import { parseBackup } from "../../src/app/backup.ts";
import { fetchFeed, logout, probeAuth, sendSessions, type Auth } from "../../src/app/server.ts";
import { day, ex, rough, same, session } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";

/** A response is built per request, since a body reads only once. */
type Answer = (() => Response) | "network error" | "stall" | { readonly afterMs: number; readonly respond: () => Response };

/** A server that answers each path from `answers` and records what was asked, in order. */
const server = (answers: Readonly<Record<string, Answer>>) => {
  const asked: string[] = [];
  const fetch = (path: string, init: { readonly signal: AbortSignal }): Promise<Response> => {
    asked.push(path);
    const answer = answers[path];
    if (answer === undefined) throw new Error(`unexpected request to ${path}`);
    if (answer === "network error") return Promise.reject(new TypeError("Failed to fetch"));
    if (answer === "stall") return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    if (typeof answer === "object") {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(answer.respond()), answer.afterMs);
        init.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal.reason);
        });
      });
    }
    return Promise.resolve(answer());
  };
  return { fetch, asked };
};

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const healthy = { "/api/health": json({ db: "ok" }) };
const signedOut = { ...healthy, "/api/me": json({ error: "not signed in" }, 401) };

describe("probeAuth", () => {
  const cases: ReadonlyArray<{ name: string; answers: Readonly<Record<string, Answer>>; auth: Auth; asked: string[] }> = [
    {
      name: "an unprovisioned server is local, and nothing past health is asked",
      answers: { "/api/health": json({ db: "unprovisioned" }) },
      auth: { kind: "local" },
      asked: ["/api/health"],
    },
    { name: "a database in error is local", answers: { "/api/health": json({ db: "error" }) }, auth: { kind: "local" }, asked: ["/api/health"] },
    { name: "health that is not 200 is local", answers: { "/api/health": json({ db: "ok" }, 500) }, auth: { kind: "local" }, asked: ["/api/health"] },
    {
      name: "health that is not JSON (a static host's index.html) is local",
      answers: { "/api/health": () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }) },
      auth: { kind: "local" },
      asked: ["/api/health"],
    },
    { name: "health that is JSON but not an object is local", answers: { "/api/health": json("ok") }, auth: { kind: "local" }, asked: ["/api/health"] },
    { name: "a network failure is local", answers: { "/api/health": "network error" }, auth: { kind: "local" }, asked: ["/api/health"] },
    { name: "signed in", answers: { ...healthy, "/api/me": json({ credentialId: "c" }) }, auth: { kind: "signed-in" }, asked: ["/api/health", "/api/me"] },
    {
      name: "/api/me answering 200 without a credential (a static host's index.html) is local",
      answers: { ...healthy, "/api/me": () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }) },
      auth: { kind: "local" },
      asked: ["/api/health", "/api/me"],
    },
    { name: "/api/me answering 200 with {} is local", answers: { ...healthy, "/api/me": json({}) }, auth: { kind: "local" }, asked: ["/api/health", "/api/me"] },
    {
      name: "/api/me answering 200 with a credentialId that is not a string is local",
      answers: { ...healthy, "/api/me": json({ credentialId: 42 }) },
      auth: { kind: "local" },
      asked: ["/api/health", "/api/me"],
    },
    {
      name: "signed out with a passkey registered",
      answers: { ...signedOut, "/api/auth/status": json({ registered: true }) },
      auth: { kind: "signed-out", registered: true },
      asked: ["/api/health", "/api/me", "/api/auth/status"],
    },
    {
      name: "signed out with no passkey yet",
      answers: { ...signedOut, "/api/auth/status": json({ registered: false }) },
      auth: { kind: "signed-out", registered: false },
      asked: ["/api/health", "/api/me", "/api/auth/status"],
    },
    {
      name: "/api/me answering anything but 200 or 401 is local",
      answers: { ...healthy, "/api/me": json({ error: "not provisioned" }, 503) },
      auth: { kind: "local" },
      asked: ["/api/health", "/api/me"],
    },
    { name: "/api/me failing on the network is local", answers: { ...healthy, "/api/me": "network error" }, auth: { kind: "local" }, asked: ["/api/health", "/api/me"] },
    {
      name: "a status that is not a boolean is local",
      answers: { ...signedOut, "/api/auth/status": json({ registered: "yes" }) },
      auth: { kind: "local" },
      asked: ["/api/health", "/api/me", "/api/auth/status"],
    },
    {
      name: "a status that is not 200 is local",
      answers: { ...signedOut, "/api/auth/status": json({ error: "internal error" }, 500) },
      auth: { kind: "local" },
      asked: ["/api/health", "/api/me", "/api/auth/status"],
    },
  ];

  for (const c of cases) {
    test(c.name, async () => {
      const { fetch, asked } = server(c.answers);
      expect(await probeAuth(fetch)).toEqual(c.auth);
      expect(asked).toEqual(c.asked);
    });
  }

  test("a server that does not answer in time is local, as soon as the limit passes", async () => {
    const { fetch, asked } = server({ "/api/health": "stall" });
    const started = performance.now();
    expect(await probeAuth(fetch, AbortSignal.timeout(20))).toEqual({ kind: "local" });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(asked).toEqual(["/api/health"]);
  });

  test("a browser without AbortSignal.timeout is local, and the probe still settles", async () => {
    const timeout = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: undefined });
    try {
      expect(await probeAuth(server({ "/api/health": json({ db: "ok" }) }).fetch)).toEqual({ kind: "local" });
    } finally {
      Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: timeout });
    }
  });

  test("the time limit covers the whole probe, not each request", async () => {
    // Each answer comes well inside the limit; all three together do not.
    const slow = (body: unknown, status = 200) => ({ afterMs: 30, respond: json(body, status) });
    const answers = { "/api/health": slow({ db: "ok" }), "/api/me": slow({ error: "not signed in" }, 401), "/api/auth/status": slow({ registered: true }) };
    expect(await probeAuth(server(answers).fetch, AbortSignal.timeout(500))).toEqual({ kind: "signed-out", registered: true });
    expect(await probeAuth(server(answers).fetch, AbortSignal.timeout(75))).toEqual({ kind: "local" });
  });
});

const realFetch = globalThis.fetch;

/** Replaces the global fetch with `answer` and records each request. */
const serve = (answer: (init: RequestInit) => Promise<Response>) => {
  const asked: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    asked.push({ url, init });
    return answer(init);
  }) as unknown as typeof fetch;
  return asked;
};

const stall = (init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));

describe("sendSessions", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const sessions = [session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2))]), rough(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))])];

  test("POSTs the sessions as a backup file the server can read, same-origin JSON, and resolves with the status", async () => {
    const asked = serve(async () => new Response(JSON.stringify({ inserted: 1, duplicates: 1 }), { status: 200 }));
    expect(await sendSessions(sessions)).toBe(200);
    expect(asked).toHaveLength(1);
    const [{ url, init }] = asked as [{ url: string; init: RequestInit }];
    expect(url).toBe("/api/sessions");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    const parsed = parseBackup(String(init.body), day(2));
    expect(parsed.ok && parsed.backup.sessions).toEqual(sessions);
  });

  test.each([
    ["a static host's index.html", new Response("<!doctype html><title>bend</title>", { status: 200, headers: { "Content-Type": "text/html" } })],
    ["JSON that is not the server's reply", new Response(JSON.stringify({ ok: true }), { status: 200 })],
    ["an empty body", new Response("", { status: 200 })],
  ])("a 200 with %s is not a store: it resolves with 0", async (_, reply) => {
    serve(async () => reply);
    expect(await sendSessions(sessions)).toBe(0);
  });

  test.each([401, 409, 500, 503])("resolves with %p rather than throwing", async (status) => {
    serve(async () => new Response(JSON.stringify({ error: "x" }), { status }));
    expect(await sendSessions(sessions)).toBe(status);
  });

  test("a network failure rejects", async () => {
    serve(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(sendSessions(sessions)).rejects.toThrow(TypeError);
  });

  test("a server that does not answer within the limit rejects", async () => {
    serve(stall);
    const started = performance.now();
    await expect(sendSessions(sessions, AbortSignal.timeout(20))).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("fetchFeed", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const feed = { activePlan: null, pendingProposals: [], notes: [], openQuestions: [] };

  test("GETs the feed same-origin and resolves with its JSON", async () => {
    const asked = serve(async () => new Response(JSON.stringify(feed), { headers: { "Content-Type": "application/json" } }));
    expect(await fetchFeed()).toEqual(feed);
    expect(asked.map((r) => [r.url, r.init.method ?? "GET", r.init.credentials])).toEqual([["/api/trainer/feed", "GET", "same-origin"]]);
  });

  test.each([
    ["a 404 before the feed ships", () => Promise.resolve(new Response(JSON.stringify({ error: "not found" }), { status: 404 }))],
    ["a 401", () => Promise.resolve(new Response(JSON.stringify({ error: "not signed in" }), { status: 401 }))],
    ["a 200 that is not JSON (a static host's index.html)", () => Promise.resolve(new Response("<!doctype html>"))],
    ["a network failure", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("%s is null", async (_label, answer) => {
    serve(answer);
    expect(await fetchFeed()).toBeNull();
  });

  test("no answer within the limit is null, not a hang", async () => {
    serve(stall);
    const started = performance.now();
    expect(await fetchFeed(AbortSignal.timeout(20))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("logout", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const stall = (init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)));

  test("a server that does not answer within the limit rejects, so Sign out can be tried again", async () => {
    serve(stall);
    const waited = new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 1_000));
    const settled = logout(AbortSignal.timeout(20)).then(
      () => "resolved",
      () => "rejected",
    );
    expect(await Promise.race([settled, waited])).toBe("rejected");
  });

  test("with no limit given, the request still has one", async () => {
    const asked = serve(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await logout();
    expect(asked[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });
});

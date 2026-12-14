import { describe, expect, test } from "bun:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { toRequest, writeResponse } from "../../server/node.ts";

/** The parts of an IncomingMessage the adapter reads, over a real stream. */
const incoming = (init: { method: string; url: string; headers: Record<string, string | string[]>; chunks?: string[]; body?: unknown }) =>
  Object.assign(Readable.from((init.chunks ?? []).map((c) => Buffer.from(c))), init) as unknown as IncomingMessage;

describe("toRequest", () => {
  test("keeps the method, path, query, repeated headers and a streamed body", async () => {
    const request = await toRequest(
      incoming({
        method: "POST",
        url: "/api/auth/login/verify?x=1",
        headers: { host: "bend.test", origin: "https://bend.test", "content-type": "application/json", "x-forwarded-for": ["1.1.1.1", "2.2.2.2"] },
        chunks: ['{"id":', '"abc"}'],
      }),
    );
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://bend.test/api/auth/login/verify?x=1");
    expect(request.headers.get("origin")).toBe("https://bend.test");
    expect(request.headers.get("x-forwarded-for")).toBe("1.1.1.1, 2.2.2.2");
    expect(await request.text()).toBe('{"id":"abc"}');
  });

  test("drops the path=<route> that the /api/:path* rewrite adds, and keeps the app's own query", async () => {
    const added = await toRequest(incoming({ method: "GET", url: "/api/sessions/spreadsheet?path=sessions%2Fspreadsheet", headers: { host: "bend.test" } }));
    expect(added.url).toBe("https://bend.test/api/sessions/spreadsheet");
    const paged = await toRequest(incoming({ method: "GET", url: "/api/sessions?after=20&limit=50&path=sessions", headers: { host: "bend.test" } }));
    expect(paged.url).toBe("https://bend.test/api/sessions?after=20&limit=50");
    // A path parameter that is not the rewrite's own is left for the route to refuse.
    const other = await toRequest(incoming({ method: "GET", url: "/api/sessions?path=x", headers: { host: "bend.test" } }));
    expect(other.url).toBe("https://bend.test/api/sessions?path=x");
    const both = await toRequest(incoming({ method: "GET", url: "/api/sessions?path=sessions&path=x", headers: { host: "bend.test" } }));
    expect(both.url).toBe("https://bend.test/api/sessions?path=x");
  });

  test("uses a body the platform already parsed, whose stream is empty", async () => {
    const request = await toRequest(incoming({ method: "POST", url: "/api/sessions", headers: { host: "bend.test" }, body: { app: "bend" } }));
    expect(await request.json()).toEqual({ app: "bend" });
    const raw = await toRequest(incoming({ method: "POST", url: "/api/sessions", headers: { host: "bend.test" }, body: "not json" }));
    expect(await raw.text()).toBe("not json");
  });

  test("a body getter that throws on malformed JSON becomes an empty body", async () => {
    const req = incoming({ method: "POST", url: "/api/sessions", headers: { host: "bend.test" } });
    Object.defineProperty(req, "body", {
      get: () => {
        throw new Error("Invalid JSON");
      },
    });
    expect(await (await toRequest(req)).text()).toBe("");
  });

  test("a GET has no body", async () => {
    const request = await toRequest(incoming({ method: "GET", url: "/api/health", headers: { host: "bend.test" } }));
    expect(request.body).toBeNull();
  });
});

describe("writeResponse", () => {
  test("writes the status, headers, every Set-Cookie and the body", async () => {
    const written: { status?: number; headers: Record<string, unknown>; body?: string } = { headers: {} };
    const res = {
      set statusCode(status: number) {
        written.status = status;
      },
      setHeader: (name: string, value: unknown) => void (written.headers[name.toLowerCase()] = value),
      end: (body: Buffer) => void (written.body = body.toString("utf8")),
    } as unknown as ServerResponse;
    const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
    headers.append("Set-Cookie", "a=1; Path=/");
    headers.append("Set-Cookie", "b=; Path=/; Max-Age=0");
    await writeResponse(res, new Response('{"ok":true}', { status: 201, headers }));
    expect(written).toEqual({
      status: 201,
      headers: { "content-type": "application/json", "cache-control": "no-store", "set-cookie": ["a=1; Path=/", "b=; Path=/; Max-Age=0"] },
      body: '{"ok":true}',
    });
  });
});

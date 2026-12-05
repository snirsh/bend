import { afterEach, describe, expect, mock, test } from "bun:test";

// The browser's passkey ceremony cannot run here; it answers with a fixed synthetic response.
mock.module("@simplewebauthn/browser", () => ({
  startAuthentication: async () => ({ id: "synthetic" }),
  startRegistration: async () => ({ id: "synthetic" }),
}));

const { loginWithPasskey, logout, registerPasskey, ServerError } = await import("../../src/app/server.ts");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers every POST with `options` for an options path and `final` for the rest. */
const serve = (final: unknown) => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = String(input);
    const body = path.endsWith("/options") ? { challenge: "c3ludGhldGlj" } : final;
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
};

const signal = () => new AbortController().signal;

describe("auth replies the client cannot read are failures", () => {
  for (const [name, run] of [
    ["sign-in", () => loginWithPasskey(signal())],
    ["setup", () => registerPasskey("synthetic-setup-token-0123", signal())],
  ] as const) {
    test(`${name} with a credentialId succeeds`, async () => {
      serve({ credentialId: "c" });
      expect(await run()).toEqual({ credentialId: "c" });
    });
    for (const reply of [{}, { credentialId: 42 }, "ok"]) {
      test(`${name} answering 200 ${JSON.stringify(reply)} fails`, async () => {
        serve(reply);
        await expect(run()).rejects.toBeInstanceOf(ServerError);
      });
    }
  }

  test("sign out with { ok: true } succeeds", async () => {
    serve({ ok: true });
    expect(await logout()).toBeUndefined();
  });

  for (const reply of [{}, { ok: "yes" }, null]) {
    test(`sign out answering 200 ${JSON.stringify(reply)} fails`, async () => {
      serve(reply);
      await expect(logout()).rejects.toBeInstanceOf(ServerError);
    });
  }

  test("sign out that never answers fails when its deadline is up", async () => {
    globalThis.fetch = (async (_input, init) => {
      const signal = init?.signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")));
      });
    }) as typeof fetch;
    await expect(logout(AbortSignal.timeout(20))).rejects.toBeTruthy();
  });

  test("sign out whose body never arrives fails when its deadline is up", async () => {
    globalThis.fetch = (async (_input, init) => {
      const signal = init?.signal;
      const stream = new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () => {
            try {
              controller.error(signal.reason ?? new DOMException("Aborted", "AbortError"));
            } catch {
              // Already errored or closed.
            }
          });
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    await expect(logout(AbortSignal.timeout(20))).rejects.toBeTruthy();
  });
});

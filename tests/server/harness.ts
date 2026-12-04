import type { PGlite } from "@electric-sql/pglite";
import { handle, type Deps } from "../../server/app.ts";
import { migratedPglite, pgliteDb } from "../db/harness.ts";
import type { Ceremony, SoftAuthenticator } from "./authenticator.ts";

export const ORIGIN = "https://bend.test";
export const RP_ID = "bend.test";
export const SETUP_TOKEN = "setup-token-0123456789";
export const HERE: Ceremony = { origin: ORIGIN, rpId: RP_ID };

export const ENV = {
  DATABASE_URL: "postgres://bend_app@db.invalid/bend",
  BEND_RP_ID: RP_ID,
  BEND_ORIGIN: ORIGIN,
  BEND_SESSION_SECRET: "a-synthetic-session-secret-of-40-chars!!",
  BEND_SETUP_TOKEN: SETUP_TOKEN,
};

/** 2026-12-04 12:00 UTC. Tests move `clock.now` to expire cookies. */
export const NOON = new Date("2026-12-04T12:00:00Z");

export type Call = { readonly status: number; readonly body: any; readonly cookies: readonly string[] };

/** A browser tab: keeps the cookies the server sets and sends them back, and posts JSON from ORIGIN by default. */
export const browser = (deps: Deps) => {
  const jar = new Map<string, string>();
  const call = async (method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Call> => {
    const headers = new Headers(method === "POST" ? { origin: ORIGIN, "content-type": "application/json", ...init.headers } : init.headers);
    if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    const body = method === "POST" ? (typeof init.body === "string" ? init.body : JSON.stringify(init.body ?? {})) : null;
    const response = await handle(new Request(`${ORIGIN}${path}`, { method, headers, body }), deps);
    const cookies = response.headers.getSetCookie();
    for (const cookie of cookies) {
      const [name = "", value = ""] = cookie.split(";")[0]!.split("=");
      if (/Max-Age=0\b/.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return { status: response.status, body: await response.json(), cookies };
  };
  return {
    jar,
    get: (path: string) => call("GET", path),
    post: (path: string, body?: unknown, headers?: Record<string, string>) => call("POST", path, { body, ...(headers ? { headers } : {}) }),
    call,
  };
};

export type Browser = ReturnType<typeof browser>;

/** A migrated PGlite behind `handle`, connected as bend_app, with a clock the test can move. */
export const provisioned = async (env: Record<string, string> = ENV) => {
  const pg: PGlite = await migratedPglite();
  const clock = { now: NOON };
  const deps: Deps = { env, db: () => pgliteDb(pg, "bend_app"), now: () => clock.now };
  return { pg, clock, deps, browser: () => browser(deps) };
};

export const register = async (tab: Browser, key: SoftAuthenticator, ceremony = HERE, token = SETUP_TOKEN): Promise<Call> => {
  const headers = { "x-bend-setup-token": token };
  const options = await tab.post("/api/auth/register/options", {}, headers);
  if (options.status !== 200) return options;
  return tab.post("/api/auth/register/verify", key.register(options.body, ceremony), headers);
};

export const login = async (tab: Browser, key: SoftAuthenticator, ceremony = HERE, counter?: number): Promise<Call> => {
  const options = await tab.post("/api/auth/login/options");
  if (options.status !== 200) return options;
  return tab.post("/api/auth/login/verify", key.login(options.body, ceremony, counter));
};

/** Inserted as the operator would, by hand: there is no revocation endpoint yet. */
export const revoke = (pg: PGlite, credentialId: string) => pg.query("insert into passkey_revocations (credential_id, reason) values ($1, 'lost phone')", [credentialId]);

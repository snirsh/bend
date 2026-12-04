import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { LoggedSession } from "../engine/types.ts";
import { toBackup } from "./backup.ts";

export type SignedIn = { readonly credentialId: string };
export type SyncResult = { readonly inserted: number; readonly duplicates: number };

/** Where this device stands with the server. "local" covers every server that is missing, unhealthy or unreachable. */
export type Auth =
  | { readonly kind: "checking" }
  | { readonly kind: "local" }
  | { readonly kind: "signed-out"; readonly registered: boolean }
  | { readonly kind: "signed-in" };

/** A reply the server refused: its status and its error text. */
export class ServerError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Every POST is same-origin JSON: the server refuses anything else (server/app.ts). */
const post = async <T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = await response.json();
  if (!response.ok) throw new ServerError(response.status, typeof json?.error === "string" ? json.error : `The server answered ${response.status}`);
  return json as T;
};

/** First run only: the setup token is the operator's BEND_SETUP_TOKEN, and the server refuses once a passkey exists. */
export const registerPasskey = async (setupToken: string): Promise<SignedIn> => {
  const headers = { "x-bend-setup-token": setupToken };
  const optionsJSON = await post<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/auth/register/options", {}, headers);
  return post<SignedIn>("/api/auth/register/verify", await startRegistration({ optionsJSON }), headers);
};

export const loginWithPasskey = async (): Promise<SignedIn> => {
  const optionsJSON = await post<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/login/options", {});
  return post<SignedIn>("/api/auth/login/verify", await startAuthentication({ optionsJSON }));
};

export const logout = (): Promise<unknown> => post("/api/auth/logout", {});

/** Sends sessions as a backup file; the server stores the ones it has not seen and skips the rest. */
export const syncSessions = (sessions: readonly LoggedSession[]): Promise<SyncResult> => post<SyncResult>("/api/sessions", toBackup(sessions, new Date().toISOString()));

type Fetch = (path: string, init: { readonly signal: AbortSignal }) => Promise<Response>;

const LOCAL: Auth = { kind: "local" };
const PROBE_MS = 4_000;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

/**
 * Asks the server where this device stands. Health must say the database is ok before anything else is asked,
 * and any other answer, a failure or no answer within the probe's time is local: the app runs from IndexedDB as before.
 */
export const probeAuth = async (fetch: Fetch, signal: AbortSignal = AbortSignal.timeout(PROBE_MS)): Promise<Auth> => {
  const get = async (path: string) => {
    const response = await fetch(path, { signal });
    return { status: response.status, body: await response.json().catch((): unknown => undefined) };
  };
  try {
    const health = await get("/api/health");
    if (health.status !== 200 || !isObject(health.body) || health.body.db !== "ok") return LOCAL;
    const me = await get("/api/me");
    if (me.status === 200) return isObject(me.body) && typeof me.body.credentialId === "string" ? { kind: "signed-in" } : LOCAL;
    if (me.status !== 401) return LOCAL;
    const status = await get("/api/auth/status");
    if (status.status !== 200 || !isObject(status.body) || typeof status.body.registered !== "boolean") return LOCAL;
    return { kind: "signed-out", registered: status.body.registered };
  } catch {
    return LOCAL;
  }
};

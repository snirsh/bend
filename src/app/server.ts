import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { LoggedSession } from "../engine/types.ts";
import { toBackup } from "./backup.ts";

export type SignedIn = { readonly credentialId: string };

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

/** Rejects when `signal` is already aborted, or when it aborts later. */
const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const timeoutSignal = (ms: number): AbortSignal => {
  try {
    return AbortSignal.timeout(ms);
  } catch {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }
};

/** Every POST is same-origin JSON: the server refuses anything else (server/app.ts). */
const post = async <T>(path: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
  const json = await (signal ? Promise.race([response.json(), aborted(signal)]) : response.json());
  if (!response.ok) throw new ServerError(response.status, typeof json?.error === "string" ? json.error : `The server answered ${response.status}`);
  return json as T;
};

/** A success the client cannot read is not a success: the auth state changes only on the reply the server sends. */
const unreadable = (): ServerError => new ServerError(0, "the server's reply was not understood");

const signedInReply = (reply: unknown): SignedIn => {
  if (isObject(reply) && typeof reply.credentialId === "string") return { credentialId: reply.credentialId };
  throw unreadable();
};

/** First run only: the setup token is the operator's BEND_SETUP_TOKEN, and the server refuses once a passkey exists. */
export const registerPasskey = async (setupToken: string, signal: AbortSignal): Promise<SignedIn> => {
  const headers = { "x-bend-setup-token": setupToken };
  const optionsJSON = await post<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/auth/register/options", {}, headers, signal);
  signal.throwIfAborted();
  const response = await startRegistration({ optionsJSON });
  signal.throwIfAborted();
  return signedInReply(await post<unknown>("/api/auth/register/verify", response, headers, signal));
};

/** A cancelled `signal` stops the ceremony between steps, so the browser's passkey prompt never opens after it. */
export const loginWithPasskey = async (signal: AbortSignal): Promise<SignedIn> => {
  const optionsJSON = await post<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/login/options", {}, {}, signal);
  signal.throwIfAborted();
  const response = await startAuthentication({ optionsJSON });
  signal.throwIfAborted();
  return signedInReply(await post<unknown>("/api/auth/login/verify", response, {}, signal));
};

// A cold function can take a few seconds. The deadline covers the headers and the body.
export const LOGOUT_MS = 8_000;

export const logout = async (limit?: AbortSignal): Promise<void> => {
  const reply = await post<unknown>("/api/auth/logout", {}, {}, limit ?? timeoutSignal(LOGOUT_MS));
  if (!isObject(reply) || reply.ok !== true) throw unreadable();
};

// vercel.json stops the function at 10 s and the rest is for the network, so a hung request never holds anything waiting.
const REQUEST_MS = 15_000;

/**
 * POSTs the sessions as a backup file and resolves with the HTTP status: the server stores the ones it has not seen and
 * skips the rest. A network failure, or no answer within the time limit, rejects. `limit` replaces the default limit.
 * A 200 counts only with the server's own reply: a page a proxy or static host answers with resolves with 0, so the
 * sessions stay pending rather than being marked synced.
 */
export const sendSessions = async (sessions: readonly LoggedSession[], limit?: AbortSignal): Promise<number> => {
  const response = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(toBackup(sessions, new Date().toISOString())),
    credentials: "same-origin",
    signal: limit ?? AbortSignal.timeout(REQUEST_MS),
  });
  if (response.status !== 200) return response.status;
  const reply: unknown = await response.json().catch(() => undefined);
  return isObject(reply) && typeof reply.inserted === "number" && typeof reply.duplicates === "number" ? 200 : 0;
};

/**
 * POSTs Snir's answer to a plan-approval question and resolves with the HTTP status. A network failure, or no answer within
 * the time limit, rejects. A 200 counts only with the server's own reply, the stored answer to this question: anything else is 0.
 */
export const sendAnswer = async (questionId: string, body: "accept" | "reject"): Promise<number> => {
  const response = await fetch("/api/trainer/answers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ questionId, body }),
    credentials: "same-origin",
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (response.status !== 200) return response.status;
  const reply: unknown = await response.json().catch(() => undefined);
  return isObject(reply) && reply.questionId === questionId ? 200 : 0;
};

/** A GET's JSON body, or null for any other status than 200, an unreadable body, a network failure or no answer in time. */
const getJson = async (path: string, limit?: AbortSignal): Promise<unknown> => {
  try {
    const response = await fetch(path, { credentials: "same-origin", signal: limit ?? AbortSignal.timeout(REQUEST_MS) });
    return response.status === 200 ? await response.json() : null;
  } catch {
    return null;
  }
};

export const fetchFeed = (limit?: AbortSignal): Promise<unknown> => getJson("/api/trainer/feed", limit);

export const fetchProgress = (limit?: AbortSignal): Promise<unknown> => getJson("/api/progress", limit);

export const fetchSpreadsheet = (limit?: AbortSignal): Promise<unknown> => getJson("/api/sessions/spreadsheet", limit);

/** Sessions per history page, so each request stays small on a slow connection. */
export const HISTORY_PAGE = 50;

/**
 * One page of the server's sessions after seq `after` (server/history.ts): the status, and the body of a 200 or undefined.
 * A network failure, or no answer within the time limit, rejects.
 */
export const fetchHistoryPage = async (after: number): Promise<{ readonly status: number; readonly body: unknown }> => {
  const response = await fetch(`/api/sessions?after=${after}&limit=${HISTORY_PAGE}`, { credentials: "same-origin", signal: AbortSignal.timeout(REQUEST_MS) });
  return { status: response.status, body: response.status === 200 ? await response.json().catch((): unknown => undefined) : undefined };
};

type Fetch = (path: string, init: { readonly signal: AbortSignal }) => Promise<Response>;

const LOCAL: Auth = { kind: "local" };
// Health alone may wait 3 s on the database, and a cold function adds more. The probe never holds up the app.
const PROBE_MS = 8_000;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

/**
 * Asks the server where this device stands. Health must say the database is ok before anything else is asked,
 * and any other answer, a failure or no answer within the probe's time is local: the app runs from IndexedDB as before.
 */
export const probeAuth = async (fetch: Fetch, limit?: AbortSignal): Promise<Auth> => {
  try {
    // Built in here: a browser without AbortSignal.timeout throws, and that is local too, not a probe that never settles.
    const signal = limit ?? AbortSignal.timeout(PROBE_MS);
    const get = async (path: string) => {
      const response = await fetch(path, { signal });
      return { status: response.status, body: await response.json().catch((): unknown => undefined) };
    };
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

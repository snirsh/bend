import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { LoggedSession } from "../engine/types.ts";
import { toBackup } from "./backup.ts";

export type SignedIn = { readonly credentialId: string };
export type SyncResult = { readonly inserted: number; readonly duplicates: number };

/** Every POST is same-origin JSON: the server refuses anything else (server/app.ts). */
const post = async <T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = await response.json();
  if (!response.ok) throw new Error(typeof json?.error === "string" ? json.error : `The server answered ${response.status}`);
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

/** Sends sessions as a backup file; the server stores the ones it has not seen and skips the rest. */
export const syncSessions = (sessions: readonly LoggedSession[]): Promise<SyncResult> => post<SyncResult>("/api/sessions", toBackup(sessions, new Date().toISOString()));

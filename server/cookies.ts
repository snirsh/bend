import { createHmac, timingSafeEqual } from "node:crypto";

export type ChallengePurpose = "register" | "login";

export type CookiePayload =
  | { readonly purpose: ChallengePurpose; readonly challenge: string; readonly exp: number }
  | { readonly purpose: "session"; readonly credentialId: string; readonly exp: number };

export const CHALLENGE_COOKIE = "__Host-bend_challenge";
export const SESSION_COOKIE = "__Host-bend_session";
export const CHALLENGE_SECONDS = 5 * 60;
export const SESSION_SECONDS = 12 * 60 * 60;

const ATTRIBUTES = "HttpOnly; Secure; SameSite=Strict; Path=/";

const mac = (secret: string, payload: string): Buffer => createHmac("sha256", secret).update(payload).digest();

export const sign = (secret: string, payload: CookiePayload): string => {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(secret, body).toString("base64url")}`;
};

/** The payload when `value` carries our signature, the wanted purpose and an expiry after `now`; null otherwise. */
export const open = <P extends CookiePayload["purpose"]>(
  secret: string,
  value: string | undefined,
  purpose: P,
  now: Date,
): (CookiePayload & { readonly purpose: P }) | null => {
  const [body, signature, extra] = (value ?? "").split(".");
  if (!body || !signature || extra !== undefined) return null;
  const given = Buffer.from(signature, "base64url");
  const expected = mac(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as CookiePayload;
  if (payload.purpose !== purpose || !(payload.exp > now.getTime() / 1000)) return null;
  return payload as CookiePayload & { readonly purpose: P };
};

export const expiresIn = (now: Date, seconds: number): number => Math.floor(now.getTime() / 1000) + seconds;

export const setCookie = (name: string, value: string, maxAge: number): string => `${name}=${value}; ${ATTRIBUTES}; Max-Age=${maxAge}`;

export const clearCookie = (name: string): string => setCookie(name, "", 0);

export const readCookies = (header: string | null): ReadonlyMap<string, string> => {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) cookies.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return cookies;
};

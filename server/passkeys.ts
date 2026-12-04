import { createHash, timingSafeEqual } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Ctx, Reply } from "./app.ts";
import { CHALLENGE_COOKIE, CHALLENGE_SECONDS, clearCookie, expiresIn, open, SESSION_COOKIE, SESSION_SECONDS, setCookie, sign, type ChallengePurpose } from "./cookies.ts";
import type { Db } from "./db.ts";

/** A credential is active until a revocation row names it. */
const ACTIVE = "not exists (select 1 from passkey_revocations r where r.credential_id = c.credential_id)";

/**
 * The credential and its first counter event in one statement, and only while no credential is active. Under
 * READ COMMITTED two registrations verifying at the same moment can both see no active credential and both land.
 * Each needed the setup token, so both passkeys are the operator's; that is accepted.
 */
const INSERT_CREDENTIAL = `
  with credential as (
    insert into passkey_credentials (credential_id, public_key, transports)
    select $1, decode($2, 'base64'), array(select jsonb_array_elements_text($3::jsonb))
    where not exists (select 1 from passkey_credentials c where ${ACTIVE})
    on conflict do nothing
    returning credential_id
  )
  insert into passkey_counter_events (credential_id, counter)
  select credential_id, $4 from credential
  returning credential_id`;

const STORED_CREDENTIAL = `
  select c.credential_id, encode(c.public_key, 'base64') as public_key, to_jsonb(c.transports) as transports,
    coalesce(max(e.counter), 0)::text as counter
  from passkey_credentials c left join passkey_counter_events e on e.credential_id = c.credential_id
  where c.credential_id = $1 and ${ACTIVE}
  group by c.credential_id`;

/**
 * Marks the login challenge used and records a counter rise ($4) in one statement. The primary key on the
 * challenge lets only one of two requests carrying it through, however close together they arrive.
 */
const USE_CHALLENGE = `
  with used as (
    insert into passkey_challenge_uses (challenge, credential_id) values ($1, $2)
    on conflict do nothing
    returning credential_id
  ),
  counter as (
    insert into passkey_counter_events (credential_id, counter)
    select credential_id, $3 from used where $4
  )
  select count(*)::int as used from used`;

export const isActive = async (db: Db, credentialId: string): Promise<boolean> =>
  (await db.query(`select 1 from passkey_credentials c where c.credential_id = $1 and ${ACTIVE}`, [credentialId])).length > 0;

const anyActive = async (db: Db): Promise<boolean> => (await db.query(`select 1 from passkey_credentials c where ${ACTIVE} limit 1`)).length > 0;

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();
/** Hashing first makes the comparison constant-time whatever the lengths. */
const tokenMatches = (given: string, expected: string): boolean => timingSafeEqual(digest(given), digest(expected));

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const reason = (error: unknown): string => (error instanceof Error ? error.message : "passkey rejected");

const challengeCookie = (ctx: Ctx, purpose: ChallengePurpose, challenge: string): string =>
  setCookie(CHALLENGE_COOKIE, sign(ctx.auth.sessionSecret, { purpose, challenge, exp: expiresIn(ctx.now, CHALLENGE_SECONDS) }), CHALLENGE_SECONDS);

const signedIn = (ctx: Ctx, credentialId: string): Reply => ({
  status: 200,
  body: { credentialId },
  cookies: [
    setCookie(SESSION_COOKIE, sign(ctx.auth.sessionSecret, { purpose: "session", credentialId, exp: expiresIn(ctx.now, SESSION_SECONDS) }), SESSION_SECONDS),
    clearCookie(CHALLENGE_COOKIE),
  ],
});

const NO_CHALLENGE: Reply = { status: 400, body: { error: "the passkey challenge is missing or expired; start again" } };

/** Registration needs the setup token and no active passkey. Checked again on verify, since options may be stale. */
const registrationRefusal = async (ctx: Ctx): Promise<Reply | null> => {
  if (!tokenMatches(ctx.request.headers.get("x-bend-setup-token") ?? "", ctx.auth.setupToken)) return { status: 403, body: { error: "wrong setup token" } };
  return (await anyActive(ctx.db)) ? { status: 409, body: { error: "a passkey is already registered" } } : null;
};

export const registerOptions = async (ctx: Ctx): Promise<Reply> => {
  const refusal = await registrationRefusal(ctx);
  if (refusal) return refusal;
  // No userID, so the library picks 32 random bytes each time. A device replaces the passkey it holds for the same
  // site and user handle, so with one fixed handle a second ceremony that the server then refuses would wipe the
  // passkey the server kept. Nothing reads the handle back.
  const options = await generateRegistrationOptions({
    rpName: "bend",
    rpID: ctx.auth.rpId,
    userName: "bend",
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return { status: 200, body: options, cookies: [challengeCookie(ctx, "register", options.challenge)] };
};

export const registerVerify = async (ctx: Ctx): Promise<Reply> => {
  const refusal = await registrationRefusal(ctx);
  if (refusal) return refusal;
  const challenge = open(ctx.auth.sessionSecret, ctx.cookies.get(CHALLENGE_COOKIE), "register", ctx.now);
  if (!challenge) return NO_CHALLENGE;
  let credential;
  try {
    const verification = await verifyRegistrationResponse({
      // The library validates the response's shape and rejects anything else.
      response: parseJson(ctx.body) as RegistrationResponseJSON,
      expectedChallenge: challenge.challenge,
      expectedOrigin: ctx.auth.origin,
      expectedRPID: ctx.auth.rpId,
      requireUserVerification: true,
    });
    if (!verification.verified) return { status: 400, body: { error: "passkey rejected" } };
    credential = verification.registrationInfo.credential;
  } catch (error) {
    return { status: 400, body: { error: reason(error) } };
  }
  const publicKey = Buffer.from(credential.publicKey).toString("base64");
  const rows = await ctx.db.query(INSERT_CREDENTIAL, [credential.id, publicKey, JSON.stringify(credential.transports ?? []), credential.counter]);
  if (rows.length === 0) return { status: 409, body: { error: "a passkey is already registered" } };
  return signedIn(ctx, credential.id);
};

export const loginOptions = async (ctx: Ctx): Promise<Reply> => {
  const rows = await ctx.db.query(`select c.credential_id, to_jsonb(c.transports) as transports from passkey_credentials c where ${ACTIVE} order by c.created_at`);
  if (rows.length === 0) return { status: 409, body: { error: "no passkey is registered" } };
  const options = await generateAuthenticationOptions({
    rpID: ctx.auth.rpId,
    allowCredentials: rows.map((r) => ({ id: String(r.credential_id), transports: r.transports as string[] })),
    userVerification: "required",
  });
  return { status: 200, body: options, cookies: [challengeCookie(ctx, "login", options.challenge)] };
};

export const loginVerify = async (ctx: Ctx): Promise<Reply> => {
  const challenge = open(ctx.auth.sessionSecret, ctx.cookies.get(CHALLENGE_COOKIE), "login", ctx.now);
  if (!challenge) return NO_CHALLENGE;
  const response = parseJson(ctx.body) as Partial<AuthenticationResponseJSON> | undefined;
  if (typeof response?.id !== "string") return { status: 400, body: { error: "expected a passkey response" } };
  const [stored] = await ctx.db.query(STORED_CREDENTIAL, [response.id]);
  if (!stored) return { status: 401, body: { error: "unknown or revoked passkey" } };
  const counter = Number(stored.counter);
  let newCounter;
  try {
    const verification = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON,
      expectedChallenge: challenge.challenge,
      expectedOrigin: ctx.auth.origin,
      expectedRPID: ctx.auth.rpId,
      credential: {
        id: response.id,
        publicKey: Buffer.from(String(stored.public_key), "base64"),
        counter,
        transports: stored.transports as string[],
      },
      requireUserVerification: true,
    });
    if (!verification.verified) return { status: 401, body: { error: "passkey rejected" } };
    newCounter = verification.authenticationInfo.newCounter;
  } catch (error) {
    return { status: 401, body: { error: reason(error) } };
  }
  // Many passkeys always report 0, so only a rise is worth a row, and the counter check never stops their replays.
  const [use] = await ctx.db.query(USE_CHALLENGE, [challenge.challenge, response.id, newCounter, newCounter > counter]);
  if (use?.used !== 1) return { status: 401, body: { error: "this sign-in was already used; start again" } };
  return signedIn(ctx, response.id);
};

/** Whether a passkey exists, so the app can offer sign-in or first-run setup. */
export const authStatus = async (ctx: Ctx): Promise<Reply> => ({ status: 200, body: { registered: await anyActive(ctx.db) } });

export const logout = async (): Promise<Reply> => ({ status: 200, body: { ok: true }, cookies: [clearCookie(SESSION_COOKIE)] });

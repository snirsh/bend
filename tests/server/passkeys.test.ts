import { describe, expect, test } from "bun:test";
import { expiresIn, SESSION_SECONDS, sign } from "../../server/cookies.ts";
import { softAuthenticator } from "./authenticator.ts";
import { ENV, HERE, login, provisioned, register, revoke, SETUP_TOKEN } from "./harness.ts";

const SESSION = "__Host-bend_session";
const CHALLENGE = "__Host-bend_challenge";

/** The cookie with one bit of its signature flipped. Editing the base64url text instead can leave the bytes as they were. */
const tamper = (cookie: string): string => {
  const [body, signature] = cookie.split(".");
  const bytes = Buffer.from(signature!, "base64url");
  bytes[0]! ^= 1;
  return `${body}.${bytes.toString("base64url")}`;
};

const counterEvents = async (pg: Awaited<ReturnType<typeof provisioned>>["pg"], credentialId: string) =>
  (await pg.query<{ counter: string }>("select counter::text from passkey_counter_events where credential_id = $1 order by at, counter", [credentialId])).rows.map((r) =>
    Number(r.counter),
  );

describe("registration", () => {
  test("with the setup token, registers the passkey, signs in and stores the credential with one counter event", async () => {
    const { pg, browser } = await provisioned();
    const tab = browser();
    const key = softAuthenticator();
    const done = await register(tab, key);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ credentialId: key.id });
    expect(done.cookies.find((c) => c.startsWith(`${SESSION}=`))).toMatch(/; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=43200$/);
    expect(tab.jar.has(CHALLENGE)).toBe(false);
    expect(await tab.get("/api/me")).toMatchObject({ status: 200, body: { credentialId: key.id } });
    expect(await counterEvents(pg, key.id)).toEqual([0]);
  });

  test("the options set a five-minute challenge cookie and ask for user verification", async () => {
    const { browser } = await provisioned();
    const tab = browser();
    const options = await tab.post("/api/auth/register/options", {}, { "x-bend-setup-token": "setup-token-0123456789" });
    expect(options.body.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(options.body.rp).toEqual({ name: "bend", id: "bend.test" });
    expect(options.cookies).toEqual([expect.stringMatching(/^__Host-bend_challenge=[\w-]+\.[\w-]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=300$/)]);
  });

  test.each([
    ["no setup token", undefined],
    ["a wrong setup token", "setup-token-0123456780"],
    ["a prefix of the setup token", "setup-token"],
  ])("is refused with %s", async (_, token) => {
    const { pg, browser } = await provisioned();
    const tab = browser();
    const options = await tab.post("/api/auth/register/options", {}, token === undefined ? {} : { "x-bend-setup-token": token });
    expect(options).toMatchObject({ status: 403, cookies: [] });
    expect((await pg.query("select 1 from passkey_credentials")).rows).toEqual([]);
  });

  test("verify re-checks the setup token", async () => {
    const { pg, browser } = await provisioned();
    const tab = browser();
    const key = softAuthenticator();
    const options = await tab.post("/api/auth/register/options", {}, { "x-bend-setup-token": "setup-token-0123456789" });
    const verify = await tab.post("/api/auth/register/verify", key.register(options.body, HERE), { "x-bend-setup-token": "wrong-token-0123456789" });
    expect(verify.status).toBe(403);
    expect((await pg.query("select 1 from passkey_credentials")).rows).toEqual([]);
  });

  test("is refused once an active passkey exists, at options and again at verify", async () => {
    const { browser } = await provisioned();
    const first = browser();
    const second = browser();
    const late = softAuthenticator();
    // Options handed out before the first passkey landed must not let a second one in.
    const stale = await second.post("/api/auth/register/options", {}, { "x-bend-setup-token": "setup-token-0123456789" });
    expect((await register(first, softAuthenticator())).status).toBe(200);
    expect((await register(browser(), softAuthenticator())).status).toBe(409);
    const verify = await second.post("/api/auth/register/verify", late.register(stale.body, HERE), { "x-bend-setup-token": "setup-token-0123456789" });
    expect(verify.status).toBe(409);
    expect((await login(browser(), late)).status).toBe(401);
  });

  // A device keeps one passkey per site and user handle, so a refused second enrollment must not replace the first.
  test("a refused second enrollment on the same device leaves it able to sign in with the stored passkey", async () => {
    const { browser } = await provisioned();
    const device = softAuthenticator();
    const [first, second] = [browser(), browser()];
    const headers = { "x-bend-setup-token": SETUP_TOKEN };
    const optionsA = await first.post("/api/auth/register/options", {}, headers);
    const optionsB = await second.post("/api/auth/register/options", {}, headers);
    const stored = await first.post("/api/auth/register/verify", device.register(optionsA.body, HERE), headers);
    expect(stored.status).toBe(200);
    expect((await second.post("/api/auth/register/verify", device.register(optionsB.body, HERE), headers)).status).toBe(409);
    const tab = browser();
    const options = await tab.post("/api/auth/login/options");
    expect(options.body.allowCredentials.map((c: { id: string }) => c.id)).toEqual([stored.body.credentialId]);
    expect(await tab.post("/api/auth/login/verify", device.login(options.body, HERE))).toMatchObject({ status: 200, body: { credentialId: stored.body.credentialId } });
  });

  test("is allowed again after the passkey is revoked, and only the new one signs in", async () => {
    const { pg, browser } = await provisioned();
    const old = softAuthenticator();
    const replacement = softAuthenticator();
    expect((await register(browser(), old)).status).toBe(200);
    await revoke(pg, old.id);
    expect((await register(browser(), replacement)).status).toBe(200);
    expect((await login(browser(), replacement)).status).toBe(200);
    expect((await login(browser(), old)).status).toBe(401);
  });

  test.each([
    ["origin", { origin: "https://evil.test", rpId: "bend.test" }],
    ["rpID", { origin: "https://bend.test", rpId: "evil.test" }],
  ])("is rejected for a ceremony with the wrong %s", async (_, ceremony) => {
    const { pg, browser } = await provisioned();
    const done = await register(browser(), softAuthenticator(), ceremony);
    expect(done.status).toBe(400);
    expect((await pg.query("select 1 from passkey_credentials")).rows).toEqual([]);
  });

  test("is rejected for a passkey that does not verify the user", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    key.verifies = false;
    expect((await register(browser(), key)).status).toBe(400);
    expect((await pg.query("select 1 from passkey_credentials")).rows).toEqual([]);
  });

  test("is rejected when the response answers another challenge", async () => {
    const { browser } = await provisioned();
    const tab = browser();
    const headers = { "x-bend-setup-token": "setup-token-0123456789" };
    await tab.post("/api/auth/register/options", {}, headers);
    const verify = await tab.post("/api/auth/register/verify", softAuthenticator().register({ challenge: "c29tZXRoaW5nLWVsc2U" }, HERE), headers);
    expect(verify.status).toBe(400);
  });
});

describe("auth status", () => {
  test("is registered only while an active passkey exists: not before registration, yes after, not once it is revoked", async () => {
    const { pg, browser } = await provisioned();
    const tab = browser();
    expect(await tab.get("/api/auth/status")).toEqual({ status: 200, body: { registered: false }, cookies: [] });
    const key = softAuthenticator();
    await register(browser(), key);
    expect(await tab.get("/api/auth/status")).toEqual({ status: 200, body: { registered: true }, cookies: [] });
    await revoke(pg, key.id);
    expect(await tab.get("/api/auth/status")).toEqual({ status: 200, body: { registered: false }, cookies: [] });
  });

  test("needs no sign-in and writes nothing", async () => {
    const { pg, browser } = await provisioned();
    await register(browser(), softAuthenticator());
    // Every insert into any other table writes an audit_log row, so an unchanged count means nothing was written.
    const audited = async () => (await pg.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0]!.n;
    const before = await audited();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) expect((await browser().get("/api/auth/status")).body).toEqual({ registered: true });
    expect(await audited()).toBe(before);
  });
});

describe("login", () => {
  test("signs in with the registered passkey, clears the challenge and records a rising counter", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    const tab = browser();
    const done = await login(tab, key);
    expect(done).toMatchObject({ status: 200, body: { credentialId: key.id } });
    expect(done.cookies).toContain("__Host-bend_challenge=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0");
    expect(tab.jar.has(CHALLENGE)).toBe(false);
    expect(await tab.get("/api/me")).toMatchObject({ status: 200, body: { credentialId: key.id } });
    expect(await counterEvents(pg, key.id)).toEqual([0, 1]);
  });

  test("the options allow exactly the active passkeys", async () => {
    const { pg, browser } = await provisioned();
    const old = softAuthenticator();
    const current = softAuthenticator();
    await register(browser(), old);
    await revoke(pg, old.id);
    await register(browser(), current);
    const options = await browser().post("/api/auth/login/options");
    expect(options.body.allowCredentials).toEqual([{ id: current.id, type: "public-key", transports: ["internal"] }]);
    expect(options.body.userVerification).toBe("required");
  });

  test("is refused before any passkey is registered", async () => {
    const { browser } = await provisioned();
    expect((await browser().post("/api/auth/login/options")).status).toBe(409);
  });

  test("a passkey that always reports 0 keeps signing in and adds no counter rows", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    expect((await login(browser(), key, HERE, 0)).status).toBe(200);
    expect((await login(browser(), key, HERE, 0)).status).toBe(200);
    expect(await counterEvents(pg, key.id)).toEqual([0]);
  });

  test("a login challenge signs in once, even for a passkey that always reports 0", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    const tab = browser();
    const options = await tab.post("/api/auth/login/options");
    const challenge = tab.jar.get(CHALLENGE)!;
    const response = key.login(options.body, HERE, 0);
    expect((await tab.post("/api/auth/login/verify", response)).status).toBe(200);
    // Whoever captured that request sends it again, challenge cookie and all.
    const replay = browser();
    replay.jar.set(CHALLENGE, challenge);
    const replayed = await replay.post("/api/auth/login/verify", response);
    expect(replayed).toMatchObject({ status: 401, body: { error: "this sign-in was already used; start again" } });
    expect(replayed.cookies.some((c) => c.startsWith(`${SESSION}=`))).toBe(false);
    expect(replay.jar.has(SESSION)).toBe(false);
    expect((await login(browser(), key, HERE, 0)).status).toBe(200);
    expect(await counterEvents(pg, key.id)).toEqual([0]);
  });

  test("two verifies of one challenge at once sign in once and record the counter rise once", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    const tab = browser();
    const options = await tab.post("/api/auth/login/options");
    const twin = browser();
    twin.jar.set(CHALLENGE, tab.jar.get(CHALLENGE)!);
    const response = key.login(options.body, HERE);
    const replies = await Promise.all([tab, twin].map((t) => t.post("/api/auth/login/verify", response)));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await counterEvents(pg, key.id)).toEqual([0, 1]);
  });

  test("a counter that goes backwards is rejected", async () => {
    const { pg, browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    expect((await login(browser(), key, HERE, 5)).status).toBe(200);
    const replayed = await login(browser(), key, HERE, 3);
    expect(replayed.status).toBe(401);
    expect(replayed.cookies).toEqual([]);
    expect(await counterEvents(pg, key.id)).toEqual([0, 5]);
  });

  test.each([
    ["origin", { origin: "https://evil.test", rpId: "bend.test" }],
    ["rpID", { origin: "https://bend.test", rpId: "evil.test" }],
  ])("is rejected for a ceremony with the wrong %s", async (_, ceremony) => {
    const { browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    const tab = browser();
    expect((await login(tab, key, ceremony)).status).toBe(401);
    expect(tab.jar.has(SESSION)).toBe(false);
  });

  test("a sign-in without user verification is rejected", async () => {
    const { browser } = await provisioned();
    const key = softAuthenticator();
    await register(browser(), key);
    key.verifies = false;
    expect((await login(browser(), key)).status).toBe(401);
  });

  test("a passkey that was never registered is rejected", async () => {
    const { browser } = await provisioned();
    await register(browser(), softAuthenticator());
    expect((await login(browser(), softAuthenticator())).status).toBe(401);
  });
});

describe("cookies", () => {
  const signedIn = async () => {
    const server = await provisioned();
    const key = softAuthenticator();
    const tab = server.browser();
    await register(tab, key);
    return { ...server, key, tab };
  };

  test("a tampered session cookie is rejected", async () => {
    const { tab } = await signedIn();
    const cookie = tab.jar.get(SESSION)!;
    const [, signature] = cookie.split(".");
    const forged = Buffer.from(JSON.stringify({ purpose: "session", credentialId: "someone-else", exp: 9_999_999_999 })).toString("base64url");
    tab.jar.set(SESSION, `${forged}.${signature}`);
    expect((await tab.get("/api/me")).status).toBe(401);
    tab.jar.set(SESSION, tamper(cookie));
    expect((await tab.get("/api/me")).status).toBe(401);
  });

  // About one signature in 1024 ends in "AA"; tampering must change it all the same.
  test("a tampered session cookie is rejected when its signature ends in AA", async () => {
    const { tab, key, clock } = await signedIn();
    let exp = expiresIn(clock.now, SESSION_SECONDS);
    while (!sign(ENV.BEND_SESSION_SECRET, { purpose: "session", credentialId: key.id, exp }).endsWith("AA")) exp -= 1;
    const cookie = sign(ENV.BEND_SESSION_SECRET, { purpose: "session", credentialId: key.id, exp });
    tab.jar.set(SESSION, cookie);
    expect((await tab.get("/api/me")).status).toBe(200);
    tab.jar.set(SESSION, tamper(cookie));
    expect((await tab.get("/api/me")).status).toBe(401);
  });

  test("the session expires after 12 hours", async () => {
    const { tab, clock } = await signedIn();
    clock.now = new Date(clock.now.getTime() + 12 * 3_600_000 - 1000);
    expect((await tab.get("/api/me")).status).toBe(200);
    clock.now = new Date(clock.now.getTime() + 1000);
    expect((await tab.get("/api/me")).status).toBe(401);
  });

  test("a login challenge expires after five minutes", async () => {
    const { tab, clock, key } = await signedIn();
    const options = await tab.post("/api/auth/login/options");
    clock.now = new Date(clock.now.getTime() + 5 * 60_000);
    expect((await tab.post("/api/auth/login/verify", key.login(options.body, HERE))).status).toBe(400);
  });

  test("a cookie signed for another purpose is rejected", async () => {
    const { tab, key } = await signedIn();
    const options = await tab.post("/api/auth/login/options");
    const challenge = tab.jar.get(CHALLENGE)!;
    const session = tab.jar.get(SESSION)!;
    tab.jar.set(SESSION, challenge);
    expect((await tab.get("/api/me")).status).toBe(401);
    tab.jar.set(CHALLENGE, session);
    expect((await tab.post("/api/auth/login/verify", key.login(options.body, HERE))).status).toBe(400);
  });

  test("a registration challenge does not verify a login", async () => {
    const { browser, key, pg } = await signedIn();
    await revoke(pg, key.id);
    const tab = browser();
    const replacement = softAuthenticator();
    const options = await tab.post("/api/auth/register/options", {}, { "x-bend-setup-token": "setup-token-0123456789" });
    expect((await tab.post("/api/auth/login/verify", replacement.login(options.body, HERE))).status).toBe(400);
  });

  test("/api/me is 401 once the passkey is revoked, though the cookie is still valid", async () => {
    const { tab, key, pg } = await signedIn();
    await revoke(pg, key.id);
    expect((await tab.get("/api/me")).status).toBe(401);
  });

  test("logout expires the session cookie", async () => {
    const { tab } = await signedIn();
    const out = await tab.post("/api/auth/logout");
    expect(out.cookies).toEqual(["__Host-bend_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"]);
    expect((await tab.get("/api/me")).status).toBe(401);
  });
});

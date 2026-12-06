import { expect, test, type Page, type Route } from "@playwright/test";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import { logPrefilled, mockServer, openWorkout, savedWorkout } from "./helpers.ts";

const WEDNESDAY = new Date("2026-01-07T12:00:00");
const TOKEN = "synthetic-setup-token-0123";

const thisWeek = (page: Page) => page.getByRole("heading", { level: 1, name: "This Week" });
const signInHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Sign in" });
const setupHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Set up your passkey" });

/** Every /api request the page sends, with the setup token header and body. */
const recordApi = (page: Page) => {
  const sent: { path: string; url: string; token: string | undefined; body: string }[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/")) sent.push({ path: url.pathname, url: r.url(), token: r.headers()["x-bend-setup-token"], body: r.postData() ?? "" });
  });
  return sent;
};

const menuItems = async (page: Page) => {
  await page.getByRole("button", { name: "Menu" }).click();
  const items = await page.getByRole("dialog").getByRole("button").allTextContents();
  await page.getByRole("button", { name: "Close" }).click();
  return items;
};

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(WEDNESDAY);
});

for (const [name, answer] of [
  ["an unprovisioned server", (route: Route) => route.fulfill({ json: { db: "unprovisioned" } })],
  ["a database in error", (route: Route) => route.fulfill({ json: { db: "error" } })],
  ["a failing health check", (route: Route) => route.fulfill({ status: 500, json: { error: "internal error" } })],
  ["an aborted health check", (route: Route) => route.abort()],
  ["a static host answering HTML", (route: Route) => route.fallback()],
] as const) {
  test(`${name}: This Week, no sign-in, nothing asked past health`, async ({ page }) => {
    const sent = recordApi(page);
    await page.route("**/api/health", answer);
    await page.goto("/");
    await expect(thisWeek(page)).toBeVisible();
    await expect.poll(() => sent.map((r) => r.path)).toEqual(["/api/health"]);
    await page.waitForLoadState("networkidle");
    expect(sent.map((r) => r.path)).toEqual(["/api/health"]);
    await expect(signInHeading(page)).toHaveCount(0);
    expect(await menuItems(page)).not.toContain("Sign out");
  });
}

test("a health check that never answers does not hold up This Week", async ({ page }) => {
  await page.route("**/api/health", () => {});
  await page.goto("/");
  await expect(thisWeek(page)).toBeVisible({ timeout: 1_000 });
  await expect(page.getByRole("button", { name: /^Start workout/ })).toBeEnabled();
});

test("signed in: This Week with Sign out in the menu, and signing out shows Sign in", async ({ page }) => {
  await mockServer(page, "signed-in");
  const sent = recordApi(page);
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/");
  await expect(thisWeek(page)).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByText("Sessions are saved on this device and sent to your server.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(signInHeading(page)).toBeVisible();
  expect(sent.filter((r) => r.path === "/api/auth/logout").map((r) => r.body)).toEqual(["{}"]);
});

test("signing out after a deferred probe keeps This Week and offers Sign in from the menu", async ({ page }) => {
  await mockServer(page, "signed-in");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/health", async (route) => {
    await answered;
    await route.fulfill({ json: { db: "ok" } });
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  const me = page.waitForResponse("**/api/me");
  await page.goto("/");
  await expect(thisWeek(page)).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  answer();
  await me;
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(thisWeek(page)).toBeVisible();
  await expect(signInHeading(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("Sign out sends one request at a time", async ({ page }) => {
  await mockServer(page, "signed-in");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const sent: string[] = [];
  await page.route("**/api/auth/logout", async (route) => {
    sent.push(route.request().url());
    await answered;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
  await page.getByRole("button", { name: "Signing out…" }).click({ force: true });
  answer();
  await expect(signInHeading(page)).toBeVisible();
  expect(sent).toHaveLength(1);
});

test("a sign-out the server does not confirm keeps you signed in and says so", async ({ page }) => {
  await mockServer(page, "signed-in");
  await page.route("**/api/auth/logout", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not sign out. Check the connection and try again.");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
});

test("a sign-out failure replaces a backup notice in the same menu", async ({ page }) => {
  await mockServer(page, "signed-in");
  await page.route("**/api/auth/logout", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export backup" }).click();
  await download;
  await expect(page.getByRole("status").filter({ hasText: "Backup downloaded." })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not sign out. Check the connection and try again.");
  await expect(page.getByText("Backup downloaded.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
});

test("a sign-out that fails after a screen change still shows the error in the new menu", async ({ page }) => {
  await mockServer(page, "signed-in");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/auth/logout", async (route) => {
    await answered;
    await route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
  await page.getByRole("button", { name: "Close" }).click();
  await openWorkout(page);
  answer();
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveText("Could not sign out. Check the connection and try again.");
});

test("signed out with a passkey: Sign in, and Continue on this device lasts for this page load", async ({ page }) => {
  await mockServer(page, "signed-out");
  await page.goto("/");
  await expect(signInHeading(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeEnabled();
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(thisWeek(page)).toBeVisible();
  expect(await menuItems(page)).not.toContain("Sign out");
  await page.reload();
  await expect(signInHeading(page)).toBeVisible();
});

test("signed out: a reload mid-workout resumes the set, not Sign in", async ({ page }) => {
  await mockServer(page, "signed-out");
  await page.goto("/");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await openWorkout(page);
  await logPrefilled(page);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(1);
  await page.reload();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(signInHeading(page)).toHaveCount(0);
});

test("a probe that settles after the first tap leaves This Week in place and offers Sign in from the menu", async ({ page }) => {
  await mockServer(page, "signed-out");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/health", async (route) => {
    await answered;
    await route.fulfill({ json: { db: "ok" } });
  });
  const me = page.waitForResponse("**/api/auth/status");
  await page.goto("/");
  await expect(thisWeek(page)).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  answer();
  await me;
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(signInHeading(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(signInHeading(page)).toBeVisible();
});

test("a menu opened by a click alone (assistive technology) also keeps This Week in place", async ({ page }) => {
  await mockServer(page, "signed-out");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/health", async (route) => {
    await answered;
    await route.fulfill({ json: { db: "ok" } });
  });
  const status = page.waitForResponse("**/api/auth/status");
  await page.goto("/");
  await expect(thisWeek(page)).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).dispatchEvent("click");
  await expect(page.getByRole("dialog")).toBeVisible();
  answer();
  await status;
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(signInHeading(page)).toHaveCount(0);
});

test("Continue during a sign-in still waiting on the server: no passkey prompt opens, and the workout is left alone", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { passkeyPrompts: number; loginOptionsSettled: number };
    w.passkeyPrompts = 0;
    w.loginOptionsSettled = 0;
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (options) => {
      w.passkeyPrompts++;
      return get(options);
    };
    const orig = window.fetch.bind(window);
    window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const result = orig(input, init);
      return url.includes("/api/auth/login/options") ? result.finally(() => void w.loginOptionsSettled++) : result;
    }, window.fetch);
  });
  await mockServer(page, "signed-out");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const verify: string[] = [];
  await page.route("**/api/auth/login/verify", (route) => {
    verify.push(route.request().url());
    return route.fulfill({ json: { credentialId: "synthetic" } });
  });
  let delivered = false;
  await page.route("**/api/auth/login/options", async (route) => {
    await answered;
    await route
      .fulfill({ json: { challenge: "c3ludGhldGljLWNoYWxsZW5nZQ", rpId: "localhost", allowCredentials: [], userVerification: "required", timeout: 60000 } })
      .catch(() => {});
    delivered = true;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(page.getByRole("button", { name: "Waiting for passkey…" })).toBeDisabled();
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await openWorkout(page);
  answer();
  // Wait until the held reply is delivered and the page's fetch has settled, then let
  // loginWithPasskey's continuation run, so a late passkey prompt would already have opened.
  await expect.poll(() => delivered).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as unknown as { loginOptionsSettled: number }).loginOptionsSettled)).toBeGreaterThan(0);
  await page.evaluate(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(await page.evaluate(() => (window as unknown as { passkeyPrompts: number }).passkeyPrompts)).toBe(0);
  expect(verify).toEqual([]);
  await expect(page.getByText(/^session [ABC]/)).toBeVisible();
  await expect(signInHeading(page)).toHaveCount(0);
});

test("after Continue on this device, the menu offers Sign in again", async ({ page }) => {
  await mockServer(page, "signed-out");
  await page.goto("/");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(thisWeek(page)).toBeVisible();
  await expect(thisWeek(page)).toBeFocused();
  expect(await menuItems(page)).toContain("Sign in");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(signInHeading(page)).toBeVisible();
  await expect(signInHeading(page)).toBeFocused();
});

test("signed out with no passkey yet: the setup screen", async ({ page }) => {
  await mockServer(page, "unregistered");
  await page.goto("/");
  await expect(setupHeading(page)).toBeVisible();
  const field = page.getByLabel("Setup token");
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAttribute("autocomplete", "one-time-code");
  await expect(page.getByRole("button", { name: "Set up passkey" })).toBeDisabled();
  await field.fill(TOKEN);
  await expect(page.getByRole("button", { name: "Set up passkey" })).toBeEnabled();
});

test("a wrong setup token shows the error and clears the field", async ({ page }) => {
  await mockServer(page, "unregistered");
  const sent = recordApi(page);
  await page.route("**/api/auth/register/options", (route) => route.fulfill({ status: 403, json: { error: "wrong setup token" } }));
  await page.goto("/");
  await page.getByLabel("Setup token").fill(TOKEN);
  await page.getByRole("button", { name: "Set up passkey" }).click();
  await expect(page.getByRole("alert")).toHaveText("That setup token was not accepted.");
  await expect(page.getByLabel("Setup token")).toHaveValue("");
  await expect(setupHeading(page)).toBeVisible();
  expect(sent.filter((r) => r.token !== undefined).map((r) => [r.path, r.token])).toEqual([["/api/auth/register/options", TOKEN]]);
});

test("setup when a passkey already exists (409) switches to Sign in", async ({ page }) => {
  await mockServer(page, "unregistered");
  await page.route("**/api/auth/register/options", (route) => route.fulfill({ status: 409, json: { error: "a passkey is already registered" } }));
  await page.goto("/");
  await page.getByLabel("Setup token").fill(TOKEN);
  await page.getByLabel("Setup token").press("Enter");
  await expect(signInHeading(page)).toBeVisible();
  await expect(signInHeading(page)).toBeFocused();
});

test("a cancelled passkey request shows the cancel error, and the button waits while the request is open", async ({ page }) => {
  await mockServer(page, "signed-out");
  // An authenticator that cannot verify the user, with no passkey on it: the browser refuses with NotAllowedError.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: false, automaticPresenceSimulation: true },
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/auth/login/options", async (route) => {
    await held;
    await route.fulfill({ json: await generateAuthenticationOptions({ rpID: "localhost", userVerification: "required", timeout: 5_000 }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(page.getByRole("button", { name: "Waiting for passkey…" })).toBeDisabled();
  release();
  await expect(page.getByRole("alert")).toHaveText("Passkey request was cancelled.");
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeEnabled();
});

test("setup with a passkey signs in, sends the token only in its header, stores it nowhere, and the passkey signs in again", async ({ page }) => {
  await mockServer(page, "unregistered");
  const sent = recordApi(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  // The server's side of both ceremonies, verified for real against the page's origin.
  let challenge = "";
  let credential: WebAuthnCredential | undefined;
  const origin = (route: Route) => new URL(route.request().url()).origin;
  await page.route("**/api/auth/register/options", async (route) => {
    const options = await generateRegistrationOptions({
      rpName: "bend",
      rpID: "localhost",
      userName: "bend",
      attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    challenge = options.challenge;
    await route.fulfill({ json: options });
  });
  await page.route("**/api/auth/register/verify", async (route) => {
    const verification = await verifyRegistrationResponse({
      response: route.request().postDataJSON(),
      expectedChallenge: challenge,
      expectedOrigin: origin(route),
      expectedRPID: "localhost",
      requireUserVerification: true,
    });
    credential = verification.registrationInfo?.credential;
    await route.fulfill(credential ? { json: { credentialId: credential.id } } : { status: 400, json: { error: "passkey rejected" } });
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  // Signed in by the ceremonies, the history read finds no sessions, where mockServer's unregistered state would answer 401.
  await page.route(
    (url) => url.pathname === "/api/sessions",
    (route) => route.fulfill({ json: { sessions: [], next: null } }),
  );
  await page.route("**/api/auth/login/options", async (route) => {
    const options = await generateAuthenticationOptions({ rpID: "localhost", allowCredentials: [{ id: credential!.id }], userVerification: "required" });
    challenge = options.challenge;
    await route.fulfill({ json: options });
  });
  await page.route("**/api/auth/login/verify", async (route) => {
    const verification = await verifyAuthenticationResponse({
      response: route.request().postDataJSON(),
      expectedChallenge: challenge,
      expectedOrigin: origin(route),
      expectedRPID: "localhost",
      credential: credential!,
      requireUserVerification: true,
    });
    await route.fulfill(verification.verified ? { json: { credentialId: credential!.id } } : { status: 401, json: { error: "passkey rejected" } });
  });

  await page.goto("/");
  await page.getByLabel("Setup token").fill(TOKEN);
  await page.getByRole("button", { name: "Set up passkey" }).click();
  await expect(thisWeek(page)).toBeVisible();
  expect(credential).toBeDefined();
  expect(await menuItems(page)).toContain("Sign out");

  expect(sent.filter((r) => r.token !== undefined).map((r) => [r.path, r.token])).toEqual([
    ["/api/auth/register/options", TOKEN],
    ["/api/auth/register/verify", TOKEN],
  ]);
  expect(sent.filter((r) => r.url.includes(TOKEN) || r.body.includes(TOKEN))).toEqual([]);
  expect(page.url()).not.toContain(TOKEN);
  const stored = await page.evaluate(async () => {
    const request = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
    const dump = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    const names: string[] = [];
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      names.push(name);
      const db = await request(indexedDB.open(name));
      for (const store of db.objectStoreNames) dump.push(JSON.stringify(await request(db.transaction(store).objectStore(store).getAll())));
      db.close();
    }
    return { names, dump: dump.join("\n") };
  });
  expect(stored.names).toContain("bend");
  expect(stored.dump).not.toContain(TOKEN);

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(signInHeading(page)).toBeVisible();
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(thisWeek(page)).toBeVisible();
  expect(await menuItems(page)).toContain("Sign out");
  expect(sent.map((r) => r.path).filter((p) => p.startsWith("/api/auth/login"))).toEqual(["/api/auth/login/options", "/api/auth/login/verify"]);
});

test("a sign-out still waiting stays the only one, even from the menu of another screen", async ({ page }) => {
  await mockServer(page, "signed-in");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const sent: string[] = [];
  await page.route("**/api/auth/logout", async (route) => {
    sent.push(route.request().url());
    await answered;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await openWorkout(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
  answer();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Sign/ })).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

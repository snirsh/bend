import { expect, test, type Page, type Route } from "@playwright/test";
import { sessionKey } from "../src/app/backup.ts";
import type { LoggedSession } from "../src/engine/types.ts";
import { finishEarly, importBackup, logPrefilled, mockServer, mockupHistory, openWorkout, savedHistory, savedSyncedKeys, syncLine } from "./helpers.ts";

// A fixed clock, so a resent backup carries the same exportedAt and the whole body can be compared.
const WEDNESDAY = new Date("2026-01-07T12:00:00");

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(WEDNESDAY);
});

/** Every POST /api/sessions body, in order. `answer` replies to each; by default the mock server does. */
const recordSyncs = async (page: Page, answer: (route: Route, nth: number) => Promise<void> = (route) => route.fallback()) => {
  const bodies: string[] = [];
  await page.route("**/api/sessions", (route) => {
    bodies.push(route.request().postData() ?? "");
    return answer(route, bodies.length);
  });
  return bodies;
};

const sessionsIn = (bodies: readonly string[]) => bodies.map((body) => (JSON.parse(body) as { sessions: unknown[] }).sessions);

const thisWeek = (page: Page) => page.getByRole("heading", { level: 1, name: "Done for today" });
const signInHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Sign in" });

/** Loads the app and waits until the auth probe has its answer from the mock server. */
const openSignedIn = async (page: Page) => {
  const me = page.waitForResponse("**/api/me");
  await page.goto("/");
  await me;
};

test("signed in and online: the finished session is sent and shows Synced", async ({ page }) => {
  await mockServer(page, "signed-in");
  const bodies = await recordSyncs(page);
  await openSignedIn(page);
  await openWorkout(page);
  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Synced");
  await expect(page.getByText("1 set · 1 move", { exact: true })).toBeVisible();
  const history = await savedHistory(page);
  expect(history).toHaveLength(1);
  expect(sessionsIn(bodies)).toEqual([history]);
  expect(JSON.parse(bodies[0]!)).toMatchObject({ app: "bend", schemaVersion: 1 });
  expect(await savedSyncedKeys(page)).toEqual([sessionKey(history[0] as unknown as LoggedSession)]);
});

test("offline: the session is saved on this device, then sent once the device is back online", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const bodies = await recordSyncs(page);
  await openSignedIn(page);
  await context.setOffline(true);
  await openWorkout(page);
  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Saved on this device");
  expect(bodies).toEqual([]);

  await context.setOffline(false);
  await expect(syncLine(page)).toHaveText("Synced");
  expect(sessionsIn(bodies)).toEqual([await savedHistory(page)]);
});

test("an unprovisioned server is never sent a session, whatever wakes the app", async ({ page, context }) => {
  await mockServer(page, "unprovisioned");
  const sent: string[] = [];
  let healthAnswers = 0;
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith("/api/")) sent.push(`${r.method()} ${pathname}`);
  });
  page.on("response", (r) => {
    if (new URL(r.url()).pathname === "/api/health") healthAnswers += 1;
  });
  const health = page.waitForResponse("**/api/health");
  await page.goto("/");
  await health;
  await openWorkout(page);
  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Saved on this device");

  await context.setOffline(true);
  await context.setOffline(false);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  // Each wake asks health again, and an unprovisioned answer stays local. Wait for those answers, not only the requests.
  await expect.poll(() => healthAnswers).toBeGreaterThanOrEqual(2);
  expect(sent.filter((r) => !r.startsWith("GET /api/health"))).toEqual([]);
  await expect(syncLine(page)).toHaveText("Saved on this device");
});

test("a server error leaves the session on this device, and coming back into view sends the same body again", async ({ page }) => {
  await mockServer(page, "signed-in");
  const bodies = await recordSyncs(page, (route, nth) => (nth === 1 ? route.fulfill({ status: 500, json: { error: "internal error" } }) : route.fallback()));
  await openSignedIn(page);
  await openWorkout(page);
  await finishEarly(page);
  await expect.poll(() => bodies.length).toBe(1);
  await expect(syncLine(page)).toHaveText("Saved on this device");

  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(syncLine(page)).toHaveText("Synced");
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
});

test("a reload while the sync is in flight keeps the session, sends it again with the same body, and marks it synced", async ({ page }) => {
  await mockServer(page, "signed-in");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies = await recordSyncs(page, async (route, nth) => {
    if (nth > 1) return route.fallback();
    await held;
    await route.abort().catch(() => {});
  });
  await openSignedIn(page);
  await openWorkout(page);
  await finishEarly(page);
  await expect.poll(() => bodies.length).toBe(1);
  await expect(syncLine(page)).toHaveText("Saved on this device");

  await page.reload();
  await expect(thisWeek(page)).toBeVisible();
  const history = await savedHistory(page);
  expect(history).toHaveLength(1);
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toBe(bodies[0]);
  expect(sessionsIn(bodies)[1]).toEqual(history);
  await expect.poll(() => savedSyncedKeys(page)).toEqual([sessionKey(history[0] as unknown as LoggedSession)]);
  release();
});

test("a 401 mid-workout keeps the workout on screen, and Sign in waits until you are back on This Week", async ({ page }) => {
  // A session stored while the server was unprovisioned is pending when the app next opens signed in.
  await mockServer(page, "unprovisioned");
  await page.goto("/");
  await importBackup(page, mockupHistory(WEDNESDAY));
  await page.unroute("**/api/**");

  await mockServer(page, "signed-in");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies = await recordSyncs(page, async (route) => {
    await held;
    await route.fulfill({ status: 401, json: { error: "not signed in" } });
  });
  await page.reload();
  // The probe said signed in before this sync started, so no tap came before its answer.
  await expect.poll(() => bodies.length).toBe(1);
  await openWorkout(page);
  await logPrefilled(page);
  release();

  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Sign (in|out)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(signInHeading(page)).toHaveCount(0);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();

  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Saved on this device");
  await expect(signInHeading(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(signInHeading(page)).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("a 401 mid-workout after a deferred probe still shows Sign in when you return to This Week", async ({ page }) => {
  await mockServer(page, "unprovisioned");
  await page.goto("/");
  await importBackup(page, mockupHistory(WEDNESDAY));
  await page.unroute("**/api/**");

  await mockServer(page, "signed-in");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/health", async (route) => {
    await answered;
    await route.fulfill({ json: { db: "ok" } });
  });
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies = await recordSyncs(page, async (route) => {
    await held;
    await route.fulfill({ status: 401, json: { error: "not signed in" } });
  });
  const me = page.waitForResponse("**/api/me");
  await page.reload();
  await openWorkout(page);
  answer();
  await me;
  await logPrefilled(page);
  release();

  await expect(signInHeading(page)).toHaveCount(0);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await finishEarly(page);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(signInHeading(page)).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("opened with the server out of reach, the app signs in and syncs once the device is back online", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  let reachable = false;
  await page.route("**/api/health", (route) => (reachable ? route.fallback() : route.abort("internetdisconnected")));
  const bodies = await recordSyncs(page);
  const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/api/health"));
  await page.goto("/");
  await failed;
  await context.setOffline(true);
  await openWorkout(page);
  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Saved on this device");

  reachable = true;
  await context.setOffline(false);
  await expect(syncLine(page)).toHaveText("Synced");
  expect(sessionsIn(bodies)).toEqual([await savedHistory(page)]);
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("a 401 while This Week is on screen keeps it there, and Sign in waits in the menu", async ({ page }) => {
  await mockServer(page, "unprovisioned");
  await page.goto("/");
  await importBackup(page, mockupHistory(WEDNESDAY));
  await page.unroute("**/api/**");

  await mockServer(page, "signed-in");
  const bodies = await recordSyncs(page, (route) => route.fulfill({ status: 401, json: { error: "not signed in" } }));
  await page.reload();
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page.getByRole("button", { name: /^Start workout/ })).toBeVisible();
  await expect(signInHeading(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign in" }).click();
  await expect(signInHeading(page)).toBeVisible();
});

test("a session finished while a sync is in flight is sent once that sync ends", async ({ page }) => {
  await mockServer(page, "unprovisioned");
  await page.goto("/");
  await importBackup(page, mockupHistory(WEDNESDAY));
  await page.unroute("**/api/**");

  await mockServer(page, "signed-in");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies = await recordSyncs(page, async (route, nth) => {
    if (nth === 1) await held;
    await route.fallback();
  });
  await page.reload();
  await expect.poll(() => bodies.length).toBe(1);
  await openWorkout(page);
  await finishEarly(page);
  await expect(syncLine(page)).toHaveText("Saved on this device");
  expect(bodies).toHaveLength(1);

  release();
  await expect(syncLine(page)).toHaveText("Synced");
  const [imported, finished] = await savedHistory(page);
  expect(sessionsIn(bodies)).toEqual([[imported], [finished]]);
});

test("signed in, an import is sent without waiting for another trigger", async ({ page }) => {
  await mockServer(page, "signed-in");
  const bodies = await recordSyncs(page);
  await openSignedIn(page);
  await importBackup(page, mockupHistory(WEDNESDAY));
  await expect.poll(() => bodies.length).toBe(1);
  expect(sessionsIn(bodies)).toEqual([await savedHistory(page)]);
});

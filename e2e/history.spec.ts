import { expect, test, type Page } from "@playwright/test";
import { sessionKey } from "../src/app/backup.ts";
import type { LoggedSession } from "../src/engine/types.ts";
import { finishEarly, logPrefilled, mockServer, openWorkout, savedHistory, savedSyncedKeys, savedWorkout, syncLine, tab, weightInput } from "./helpers.ts";
import { savedCursor, serverSessions, sheetSession, syncedSession, wake } from "./server-history.ts";

// Wednesday. The last session on the server was Monday's A, so today is B.
const WEDNESDAY = new Date("2026-01-07T12:00:00");

/** Server history: a spreadsheet intro workout, which the app reads past, then Monday's A synced from another device. */
const HISTORY = [sheetSession(1), syncedSession(2, "2026-01-05", "A", ["smith-squat", 80, 8, 2], ["chest-supported-row", 60, 10, 2], ["bench-press", 60, 8, 2])];

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(WEDNESDAY);
});

/** Loads the app signed in and waits until the history read has landed on the device. */
const openWithHistory = async (page: Page, sessions: number) => {
  await page.goto("/");
  // Read storage only once the app has opened it: an earlier read would create the database without its stores.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(sessions);
};

const upNextTarget = (page: Page, move: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 2, name: move }) })
    .locator(".target");

test("history read from the server prescribes weights: Up next and the workout show them, not a starting weight to pick", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, [...HISTORY]);
  await openWithHistory(page, 1);

  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  await expect(upNextTarget(page, "Smith squat")).toHaveText("80 kg");
  await expect(upNextTarget(page, "Bench press")).toHaveText("60 kg");
  await expect(page.getByText("Pick a starting weight")).toHaveCount(0);

  await tab(page, "Today").click();
  await openWorkout(page);
  await expect(page.getByText(/^session B/)).toBeVisible();
  await expect(weightInput(page)).toHaveValue("80");
  await expect(page.getByText("pick a starting weight")).toHaveCount(0);
});

test("a later spreadsheet row changes nothing: Up next keeps the app's weight and rotation", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, [
    syncedSession(1, "2026-01-03", "A", ["smith-squat", 80, 8, 2], ["chest-supported-row", 60, 10, 2], ["bench-press", 60, 8, 2]),
    // Two days later the spreadsheet says the bench went to 100 kg.
    sheetSession(2),
  ]);
  await openWithHistory(page, 1);

  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  await expect(upNextTarget(page, "Bench press")).toHaveText("60 kg");
});

test("a lift whose only history is in the spreadsheet still asks for a starting weight", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, [sheetSession(1)]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The read has landed once the cursor has moved past the row.
  await expect.poll(() => savedCursor(page)).toBe(1);
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  await expect(upNextTarget(page, "Smith squat")).toHaveText("Pick a starting weight");
  expect(await savedHistory(page)).toEqual([]);
});

test("with the server unreachable after one read, the app still prescribes from the history on the device", async ({ page }) => {
  await mockServer(page, "signed-in");
  const server = await serverSessions(page, [...HISTORY]);
  await openWithHistory(page, 1);
  expect(server.reads).toEqual([0]);

  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await tab(page, "Up next").click();
  await expect(upNextTarget(page, "Smith squat")).toHaveText("80 kg");
  await tab(page, "Today").click();
  await openWorkout(page);
  await expect(weightInput(page)).toHaveValue("80");
  expect(server.reads).toEqual([0]);
  expect(await savedHistory(page)).toHaveLength(1);
});

test("a session logged here comes back from the server once, and one whose sync reply was lost is not sent again", async ({ page }) => {
  await mockServer(page, "signed-in");
  // The server stores the first POST but its reply never arrives intact.
  const server = await serverSessions(page, [HISTORY[1]!], (nth) => (nth === 1 ? 500 : 200));
  await openWithHistory(page, 1);

  await openWorkout(page);
  await finishEarly(page);
  await expect.poll(() => server.posts.length).toBe(1);
  expect(server.rows).toHaveLength(2);
  await expect(syncLine(page)).toHaveText("Saved on this device");

  // The next run reads the session back before it sends: it is marked synced, stored once, and not sent again.
  await wake(page);
  await expect(syncLine(page)).toHaveText("Synced");
  expect(server.posts).toHaveLength(1);
  const history = await savedHistory(page);
  expect(history).toHaveLength(2);
  // Every stored session is marked synced.
  const synced = new Set(await savedSyncedKeys(page));
  expect(synced.size).toBe(2);
  for (const s of history) expect(synced.has(sessionKey(s as unknown as LoggedSession))).toBe(true);
  expect(server.rows).toHaveLength(2);
});

test("history that lands during a workout with nothing changed prescribes it again, and This Week prescribes from it after", async ({ page }) => {
  await mockServer(page, "signed-in");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await serverSessions(page, [...HISTORY], () => 200, held);
  await page.goto("/");
  await openWorkout(page);
  await expect(page.getByText(/^session A/)).toBeVisible();
  await expect(weightInput(page)).toHaveValue("");

  release();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  // The history makes B next, and nothing was changed yet, so the workout becomes B.
  await expect(page.getByText(/^session B/)).toBeVisible();

  await page.getByRole("button", { name: "This week" }).click();
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  await expect(upNextTarget(page, "Smith squat")).toHaveText("80 kg");
});

test("history that lands during a workout with a set logged leaves the workout and its set as they were", async ({ page }) => {
  await mockServer(page, "signed-in");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await serverSessions(page, [...HISTORY], () => 200, held);
  await page.goto("/");
  await openWorkout(page);
  await expect(page.getByText(/^session A/)).toBeVisible();
  await logPrefilled(page);

  release();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  await expect(page.getByText(/^session A/)).toBeVisible();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  expect((await savedWorkout(page))?.logged).toHaveLength(1);
});

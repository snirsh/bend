import { expect, test, type Page } from "@playwright/test";
import { sessionKey } from "../src/app/backup.ts";
import { calendarDate } from "../src/engine/dates.ts";
import { exerciseId, type LoggedSession } from "../src/engine/types.ts";
import {
  addPastSet,
  dayTitle,
  importBackup,
  GYM_DAY,
  gymPlan,
  holdWrites,
  mockServer,
  openPastSession,
  openProgress,
  releaseWrites,
  reviewPastSession,
  savedHistory,
  swappableFeed,
  tab,
  trainerFeed,
  weekHeading,
} from "./helpers.ts";
import { serverSessions, syncedSession, type ServerSession } from "./server-history.ts";

// Wednesday 2026-01-07. The server holds Monday's A, so today is B: Goblet squat, Push-up and Dumbbell row, dumbbell moves
// of 2 sets of 8-12 that go up 2 kg.
const MONDAY_A = syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 12, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2]);

const session = (date: string, letter: "A" | "B" | "C", ...lifts: [id: string, weight: number, reps: number, rir: number][]): LoggedSession => ({
  date: calendarDate(date),
  letter,
  exercises: lifts.map(([id, weight, reps, rir]) => ({ exerciseId: exerciseId(id), sets: [{ weight, reps, rir }] })),
  tags: [],
});

/** Signed in on GYM_DAY with the gym plan and `rows` on the server, on Progress. */
const signedIn = async (page: Page, rows: ServerSession[] = [MONDAY_A]) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in");
  await swappableFeed(page, { ...trainerFeed(), activePlan: gymPlan() });
  const server = await serverSessions(page, rows);
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(rows.length);
  await openProgress(page);
  return server;
};

const save = async (page: Page) => {
  await page.getByRole("button", { name: "Save session" }).click();
  // Said politely, from a status line that was there before the message, after the heading that takes focus.
  await expect(page.getByRole("status").filter({ hasText: "Session added." })).toHaveCount(1);
  await expect(page.locator(".notice", { hasText: "Session added." })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
};

const posted = (server: Awaited<ReturnType<typeof serverSessions>>) => server.posts.flat().map(sessionKey);

test("a past session is checked, stored as an import stores it, listed in History and sent to the server", async ({ page }) => {
  const server = await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-02", "C", ["Goblet squat", 22, 10, 2], ["Goblet squat", 22, 9, 1], ["Push-up", 8, 12, 3]);
  // The confirm step shows what will be stored and that it is for good.
  await expect(page.getByText("A saved session can’t be edited or deleted. Entering it again adds a second session.")).toBeVisible();
  await expect(page.getByText("Jan 2 · 3 sets · 2 moves")).toBeVisible();
  await expect(page.getByRole("table", { name: "Goblet squat" }).getByRole("row")).toHaveCount(3);
  // Before Monday, it is not today's and does not move the rotation: nothing more to say.
  await expect(page.getByText(/today’s session|next letter/)).toHaveCount(0);
  await save(page);
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeVisible();
  const added = session("2026-01-02", "C", ["goblet-squat", 22, 10, 2], ["push-up", 8, 12, 3]);
  const stored = {
    ...added,
    exercises: [
      {
        exerciseId: exerciseId("goblet-squat"),
        sets: [
          { weight: 22, reps: 10, rir: 2 },
          { weight: 22, reps: 9, rir: 1 },
        ],
      },
      added.exercises[1]!,
    ],
  };
  await expect.poll(() => savedHistory(page)).toContainEqual(stored);
  await expect.poll(() => posted(server)).toEqual([sessionKey(stored)]);
  await page.getByRole("button", { name: "Progress" }).click();
  await expect(page.getByRole("button", { name: "Jan 2, Session C, 3 sets" })).toBeFocused();
});

test("a session dated today marks Today done and moves the rotation to the next letter", async ({ page }) => {
  await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-07", "B", ["Goblet squat", 26, 8, 2]);
  await expect(page.getByText("This counts as today’s session: Today will show done and the next letter becomes C.")).toBeVisible();
  await save(page);
  await tab(page, "Today").click();
  await expect(weekHeading(page)).toBeVisible();
  await expect(dayTitle(page)).toHaveText("Done for today");
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeVisible();
});

test("a backfill before the last session changes the next targets as the engine says, and the app still opens", async ({ page }) => {
  // Monday missed the squat (7 reps, under 8): today's target holds at 24 kg. A second miss before it is two in a row, so
  // the engine steps the squat down to 22 kg.
  await signedIn(page, [syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 7, 2])]);
  await tab(page, "Up next").click();
  const squat = page.locator(".planned", { has: page.getByRole("heading", { name: "Goblet squat" }) });
  await expect(squat.locator(".target")).toHaveText("24 kg");
  await tab(page, "History").click();
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-02", "C", ["Goblet squat", 24, 6, 2]);
  const effect = page.getByText("From these sets, next targets change:").locator("..");
  await expect(effect.getByRole("listitem")).toContainText("Goblet squat: ");
  await expect(effect.getByRole("listitem").locator(".sr")).toHaveText(["2 sets of 8 reps at 24 kg", "2 sets of 8 reps at 22 kg"]);
  await save(page);
  await tab(page, "Up next").click();
  await expect(squat.locator(".target")).toHaveText("22 kg");
  // Stored after Monday but dated before it: the engine orders by date, so a reload opens This Week, not the failed screen.
  await page.reload();
  await expect(weekHeading(page)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await tab(page, "Up next").click();
  await expect(squat.locator(".target")).toHaveText("22 kg");
});

test("a session identical to one already stored is refused, and nothing is added", async ({ page }) => {
  const server = await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-05", "A", ["Goblet squat", 24, 12, 2], ["Push-up", 10, 9, 2], ["Dumbbell row", 20, 10, 2]);
  await expect(page.getByRole("alert")).toHaveText("This exact session is already saved. Saving it again would add nothing.");
  await expect(page.getByRole("button", { name: "Save session" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to edit" }).last().click();
  await expect(page.getByRole("button", { name: "Review and save" })).toBeFocused();
  expect(await savedHistory(page)).toHaveLength(1);
  expect(server.posts).toEqual([]);
});

test("offline, a past session is saved on the device and sent once it is back online", async ({ page, context }) => {
  const server = await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-06", "B", ["Dumbbell row", 20, 11, 2]);
  await context.setOffline(true);
  await save(page);
  const added = session("2026-01-06", "B", ["dumbbell-row", 20, 11, 2]);
  const key = sessionKey(added);
  await expect.poll(() => savedHistory(page)).toContainEqual(added);
  expect(server.posts).toEqual([]);
  await context.setOffline(false);
  await expect.poll(() => posted(server)).toEqual([key]);
});

test("signed out of any server, a past session stays on this device", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions" && sent.push(r.url()));
  await page.clock.setFixedTime(GYM_DAY);
  await page.goto("/");
  await expect(weekHeading(page)).toBeVisible();
  await openProgress(page);
  await openPastSession(page);
  await page.getByLabel("Date").fill("2026-01-06");
  await page.getByRole("button", { name: "Review and save" }).click();
  // No set yet: the move list says so, and takes focus with its message.
  await expect(page.getByText("Add at least one set.")).toBeVisible();
  await expect(page.getByLabel("Move", { exact: true })).toBeFocused();
  await addPastSet(page, "Smith squat", 80, 8, 2);
  await page.getByRole("button", { name: "Review and save" }).click();
  await save(page);
  await page.reload();
  await expect(weekHeading(page)).toBeVisible();
  await openProgress(page);
  await expect(page.getByRole("button", { name: "Jan 6, Session A, 1 set" })).toBeVisible();
  expect(sent).toEqual([]);
});

test("the form says what to fix, next to the field, and takes no date after today", async ({ page }) => {
  await signedIn(page);
  await openPastSession(page);
  await expect(page.getByLabel("Date")).toHaveAttribute("max", "2026-01-07");
  // A sub-flow of Progress: no tab bar to tap away from a half-filled form.
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add set" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Pick a weight to add this set." })).toBeVisible();
  await page.getByRole("button", { name: "Review and save" }).click();
  await expect(page.getByLabel("Date")).toBeFocused();
  await expect(page.getByLabel("Date")).toHaveAccessibleDescription("Pick the date of the session.");
  await expect(page.getByLabel("Move", { exact: true })).toHaveAccessibleDescription("Add at least one set.");
  await page.getByLabel("Date").fill("2026-01-08");
  await page.getByRole("button", { name: "Review and save" }).click();
  await expect(page.getByLabel("Date")).toHaveAccessibleDescription("Pick today or an earlier date.");
  // Back on Progress, focus returns to the button that opened the form.
  await page.getByRole("button", { name: "Progress" }).click();
  await expect(page.getByRole("button", { name: "Add a past session" })).toBeFocused();
  await openPastSession(page);
  // A set taken off again leaves no move behind.
  await addPastSet(page, "Push-up", 10, 9, 2);
  await expect(page.getByRole("status").filter({ hasText: "Set 1 of Push-up added." })).toBeVisible();
  await page.getByRole("button", { name: "Remove set 1 of Push-up" }).click();
  await expect(page.getByRole("table")).toHaveCount(0);
  // Its button went with its table: focus waits on the move picker, and the removal is said.
  await expect(page.getByLabel("Move", { exact: true })).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "Set 1 of Push-up removed." })).toBeVisible();
});

test("the form is not in reach during a workout", async ({ page }) => {
  await signedIn(page);
  await expect(page.getByRole("button", { name: "Add a past session" })).toBeVisible();
  await tab(page, "Today").click();
  await page.getByRole("button", { name: /^Start workout/ }).click();
  await expect(page.getByText(/^session B/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a past session" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
});

test("a session stored after Review, as by another tab, is refused at Save and nothing is added twice", async ({ page }) => {
  const server = await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-06", "B", ["Dumbbell row", 20, 11, 2]);
  // The same session arrives through Import backup while the confirm step is open.
  await importBackup(page, {
    app: "bend",
    schemaVersion: 1,
    exportedAt: "2026-01-07T12:00:00.000Z",
    sessions: [session("2026-01-06", "B", ["dumbbell-row", 20, 11, 2])],
  });
  await expect(page.getByRole("alert")).toHaveText("This exact session is already saved. Saving it again would add nothing.");
  await expect(page.getByRole("button", { name: "Save session" })).toHaveCount(0);
  await expect.poll(async () => (await savedHistory(page)).length).toBe(2);
  await expect.poll(() => posted(server)).toHaveLength(1);
});

test("the whole form works from the keyboard", async ({ page }) => {
  await signedIn(page);
  await page.getByRole("button", { name: "Add a past session" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Add a past session" })).toBeVisible();
  // The date is the browser's own field, which takes its digits in the device locale's order.
  await page.getByLabel("Date").fill("2026-01-06");
  // Weight, reps, then RIR by arrow keys; Enter in a field adds the set, as the form's submit.
  await page.getByLabel("Weight", { exact: true }).focus();
  await page.keyboard.type("20");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Reps", { exact: true })).toBeFocused();
  await page.keyboard.type("10");
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "2", exact: true })).toBeChecked();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByLabel("Reps", { exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Set 1 of Goblet squat added." })).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Add set" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Review and save" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Save session" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".notice", { hasText: "Session added." })).toBeVisible();
});

test("while Save runs, the way back to the form is shut, so no edit is lost when the session opens", async ({ page }) => {
  await signedIn(page);
  await openPastSession(page);
  await reviewPastSession(page, "2026-01-06", "B", ["Dumbbell row", 20, 11, 2]);
  await holdWrites(page, "sessions");
  await page.getByRole("button", { name: "Save session" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  const back = page.getByRole("button", { name: "Back to edit" });
  await expect(back.last()).toBeDisabled();
  // The app bar's back button does nothing until the save ends.
  await back.first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review and save" })).toHaveCount(0);
  await releaseWrites(page);
  await expect(page.locator(".notice", { hasText: "Session added." })).toBeVisible();
});

test("signing in from the form, or going on without, comes back to the form as it was left", async ({ page }) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-out");
  await page.goto("/");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(weekHeading(page)).toBeVisible();
  await openProgress(page);
  await openPastSession(page);
  await page.getByLabel("Date").fill("2026-01-06");
  await addPastSet(page, "Smith squat", 80, 8, 2);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeFocused();
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Add a past session" })).toBeVisible();
  await expect(page.getByLabel("Date")).toHaveValue("2026-01-06");
  await expect(page.getByRole("table", { name: "Smith squat" }).getByRole("row")).toHaveCount(2);
});

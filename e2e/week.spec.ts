import { expect, test, type Page } from "@playwright/test";
import {
  dayTitle,
  holdWrites,
  importBackup,
  logPrefilled,
  logSetButton,
  mockupHistory,
  openWeek,
  openWorkout,
  releaseWrites,
  savedHistory,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  sessionOn,
  tab,
  todayCard,
  weekHeading,
  weightInput,
} from "./helpers.ts";

// The week of Sun 2026-01-04 .. Sat 2026-01-10, as in tests/week.test.ts.
const slotButtons = (page: Page) => page.locator(".slot").getByRole("button");
const expectSlots = async (page: Page, names: readonly string[]) => {
  await expect(slotButtons(page)).toHaveCount(names.length);
  for (const [i, name] of names.entries()) await expect(slotButtons(page).nth(i)).toHaveAccessibleName(`${name}, preview`);
};
const nudge = (page: Page) => page.getByRole("status").filter({ hasText: "Every training day left" });
const start = (page: Page) => page.getByRole("button", { name: /^Start workout/ });

test("an empty history on a Sunday: a training day, A next, no nudge", async ({ page }) => {
  await openWeek(page, "2026-01-04");
  await expect(weekHeading(page)).toBeVisible();
  await expect(dayTitle(page)).toHaveText("Training day");
  await expect(page.getByText("Jan 4 – 10", { exact: true })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toBeVisible();
  await expectSlots(page, ["Session A, Next", "Session B, Open", "Session C, Open"]);
  await expect(page.locator('.slot[data-state="next"]')).toHaveCount(1);
  await expect(nudge(page)).toHaveCount(0);
  await expect(start(page)).toHaveText("Start workout · A");
  await expect(page.getByRole("heading", { name: "Trainer notes" })).toBeVisible();
  await expect(page.getByText("No notes yet. Notes from your trainer will show here.")).toBeVisible();
});

test("mid-week with nothing done yet: every day left is needed, so it nudges", async ({ page }) => {
  await openWeek(page, "2026-01-07", [sessionOn("2026-01-01", "A")]);
  await expectSlots(page, ["Session B, Next", "Session C, Open", "Session A, Open"]);
  await expect(nudge(page)).toHaveText("Every training day left counts toward 2 sessions.");
});

test("mid-week with one done Monday: two days left for one, no nudge", async ({ page }) => {
  await openWeek(page, "2026-01-07", [sessionOn("2026-01-05", "A")]);
  await expectSlots(page, ["Session A, Done · Mon 5", "Session B, Next", "Session C, Open"]);
  await expect(page.locator('.slot[data-state="done"] .slot-mark')).toHaveCount(1);
  await expect(nudge(page)).toHaveCount(0);
});

test("Thursday with nothing done: 2 is out of reach, so no nudge and no missed slot yet", async ({ page }) => {
  await openWeek(page, "2026-01-08");
  await expect(dayTitle(page)).toHaveText("Training day");
  await expectSlots(page, ["Session A, Next", "Session B, Open", "Session C, Open"]);
  await expect(nudge(page)).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("Thursday with one done and today open: today's workout reaches 2, no nudge", async ({ page }) => {
  await openWeek(page, "2026-01-08");
  await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-08T12:00:00.000Z", sessions: [sessionOn("2026-01-05", "A")] });
  await expectSlots(page, ["Session A, Done · Mon 5", "Session B, Next", "Session C, Open"]);
  await expect(nudge(page)).toHaveCount(0);
});

test("two done: the third stays next midweek and turns optional after Thursday", async ({ page }) => {
  const twoDone = [sessionOn("2026-01-04", "A"), sessionOn("2026-01-06", "B")];
  await openWeek(page, "2026-01-08", twoDone);
  await expectSlots(page, ["Session A, Done · Sun 4", "Session B, Done · Tue 6", "Session C, Next"]);

  await page.clock.setFixedTime(new Date("2026-01-09T12:00:00"));
  await page.reload();
  await expect(dayTitle(page)).toHaveText("Rest day");
  await expectSlots(page, ["Session A, Done · Sun 4", "Session B, Done · Tue 6", "Session C, Optional"]);
  await expect(page.locator('.slot[data-state="missed"]')).toHaveCount(0);
  await expect(nudge(page)).toHaveCount(0);
});

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => s === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

const openWeekNearMidnight = async (page: Page) => {
  const at = new Date("2026-01-08T23:59:00");
  await page.clock.install({ time: at });
  await page.goto("/");
  await importBackup(page, {
    app: "bend",
    schemaVersion: 1,
    exportedAt: at.toISOString(),
    sessions: [sessionOn("2026-01-04", "A"), sessionOn("2026-01-06", "B")],
  });
  await expect(dayTitle(page)).toHaveText("Training day");
};

test("a screen left open overnight shows the new day when it comes back into view", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-04", "A"), sessionOn("2026-01-06", "B")]);
  await expect(dayTitle(page)).toHaveText("Training day");
  await page.clock.setFixedTime(new Date("2026-01-09T12:00:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(dayTitle(page)).toHaveText("Rest day");
  await expect(slotButtons(page).last()).toHaveAccessibleName("Session C, Optional, preview");
});

test("a screen left open overnight, still in view, shows the new day at midnight", async ({ page }) => {
  await openWeekNearMidnight(page);
  await page.clock.fastForward(60_000);
  await expect(dayTitle(page)).toHaveText("Rest day");
  await expect(slotButtons(page).last()).toHaveAccessibleName("Session C, Optional, preview");
});

test("a screen hidden before midnight does not refresh until it is shown again", async ({ page }) => {
  await openWeekNearMidnight(page);
  await setVisibility(page, "hidden");
  await page.clock.fastForward(60_000);
  await expect(dayTitle(page)).toHaveText("Training day");
  await setVisibility(page, "visible");
  await expect(dayTitle(page)).toHaveText("Rest day");
});

test("Friday with one done: a rest day with one missed and one optional", async ({ page }) => {
  await openWeek(page, "2026-01-09", [sessionOn("2026-01-05", "A")]);
  await expect(dayTitle(page)).toHaveText("Rest day");
  await expect(page.getByText("Friday · 1 done · minimum 2")).toBeVisible();
  await expectSlots(page, ["Session A, Done · Mon 5", "Session B, Missed", "Session C, Optional"]);
  await expect(nudge(page)).toHaveCount(0);
  // Still available on a rest day, but not the primary action.
  await expect(start(page)).toHaveText("Start workout anyway · B");
  await expect(start(page)).toHaveClass(/\bbtn-secondary\b/);
  await expect(start(page)).not.toHaveClass(/\bbtn-primary\b/);
});

test("a session logged today: done for today", async ({ page }) => {
  await openWeek(page, "2026-01-05", [sessionOn("2026-01-05", "A")]);
  await expect(dayTitle(page)).toHaveText("Done for today");
  await expect(start(page)).toHaveText("Start workout anyway · B");
});

test("a week across the new year reads Dec 27 – Jan 2", async ({ page }) => {
  await openWeek(page, "2026-12-31", [sessionOn("2026-12-30", "A")]);
  await expect(page.getByText("Dec 27 – Jan 2", { exact: true })).toBeVisible();
  await expect(slotButtons(page).first()).toHaveAccessibleName("Session A, Done · Wed 30, preview");
});

test("Start workout opens the workout for the letter shown next", async ({ page }) => {
  await openWeek(page, "2026-01-07", [sessionOn("2026-01-05", "A"), sessionOn("2026-01-06", "B")]);
  await expect(page.locator('.slot[data-state="next"]').getByRole("button")).toHaveAccessibleName("Session C, Next, preview");
  await expect(start(page)).toHaveText("Start workout · C");
  await start(page).click();
  await expect(page.getByText(/^session C · /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
});

/** Each move on the Today card: its name, its sets × reps, and what a screen reader hears for them. */
const cardMoves = async (page: Page) => {
  const moves = todayCard(page).getByRole("listitem");
  return {
    names: await moves.locator("> span:first-child").allTextContents(),
    doses: await moves.locator(".last [aria-hidden]").allTextContents(),
    words: await moves.locator(".last .sr").allTextContents(),
  };
};
const previewMoves = async (page: Page) => {
  const moves = page.locator(".planned");
  return {
    names: await moves.getByRole("heading", { level: 2 }).allTextContents(),
    doses: await moves.locator(".last [aria-hidden]").allTextContents(),
    words: await moves.locator(".last .sr").allTextContents(),
  };
};

test("the Today card lists the next session's moves and doses as its preview does, and Start opens that workout", async ({ page }) => {
  // A on Monday, so B is next. The dev fixture's B: the catalog's sets and rep ranges.
  const b = {
    names: ["Smith squat", "Chest supported row", "Bench press"],
    doses: ["3 × 5–10", "3 × 8–10", "3 × 8–10"],
    words: ["3 sets of 5 to 10 reps", "3 sets of 8 to 10 reps", "3 sets of 8 to 10 reps"],
  };
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await expect(todayCard(page).getByText("Session B", { exact: true })).toBeVisible();
  expect(await cardMoves(page)).toEqual(b);
  await page.getByRole("button", { name: "Session B, Next, preview" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  expect(await previewMoves(page)).toEqual(b);

  await tab(page, "Today").click();
  await expect(start(page)).toHaveText("Start workout · B");
  await expect(start(page)).toHaveClass(/\bbtn-primary\b/);
  await start(page).click();
  await expect(page.getByText(/^session B · /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
});

test("a deload shows on the Today card as on the preview: one set fewer, and Start anyway on a rest day opens it", async ({ page }) => {
  // Nine days after A, on a Wednesday: the engine's deload takes a set off each move.
  const deload = { names: ["Smith squat", "Chest supported row", "Bench press"], doses: ["2 × 5–10", "2 × 8–10", "2 × 8–10"] };
  await openWeek(page, "2026-01-16", [sessionOn("2026-01-05", "A")]);
  await expect(dayTitle(page)).toHaveText("Rest day");
  const card = await cardMoves(page);
  expect({ names: card.names, doses: card.doses }).toEqual(deload);
  await page.getByRole("button", { name: "Session B, Missed, preview" }).click();
  const preview = await previewMoves(page);
  expect({ names: preview.names, doses: preview.doses }).toEqual(deload);

  await tab(page, "Today").click();
  await expect(start(page)).toHaveText("Start workout anyway · B");
  await start(page).click();
  await expect(page.getByText(/^session B · deload · /)).toBeVisible();
});

test("at 320 px This Week, the next session's preview and Progress fit the width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await expect(page.getByRole("button", { name: "Session B, Done · Mon 5, preview" })).toBeVisible();
  expect(await width()).toBeLessThanOrEqual(320);
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeVisible();
  expect(await width()).toBeLessThanOrEqual(320);
  await tab(page, "History").click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  expect(await width()).toBeLessThanOrEqual(320);
});

test("the way back to this week: before any set, and from the finished screen", async ({ page }) => {
  await openWeek(page, "2026-01-07");
  await importBackup(page, mockupHistory(new Date("2026-01-07T12:00:00")));
  await openWorkout(page);
  const back = page.getByRole("button", { name: "This week", exact: true });
  await back.click();
  await expect(dayTitle(page)).toHaveText("Training day");

  await openWorkout(page);
  await logPrefilled(page);
  // With a set logged, the way out is Finish early.
  await expect(back).toHaveCount(0);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { name: "Session B saved" })).toBeVisible();
  await expect(back).toBeVisible();
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(dayTitle(page)).toHaveText("Done for today");
  await expect(page.locator('.slot[data-state="done"]').last().getByRole("button")).toHaveAccessibleName(/^Session B, Done · /);
});

test("import keeps you on the screen you were on", async ({ page }) => {
  await openWeek(page, "2026-01-07");
  await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T12:00:00.000Z", sessions: [sessionOn("2026-01-05", "A")] });
  await expect(slotButtons(page).first()).toHaveAccessibleName("Session A, Done · Mon 5, preview");

  await openWorkout(page);
  await expect(page.getByText(/^session B · /)).toBeVisible();
  // With nothing logged, the workout is prescribed again from the new history.
  await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T12:00:00.000Z", sessions: [sessionOn("2026-01-06", "B")] });
  await expect(page.getByText(/^session C · /)).toBeVisible();
});

test("a history the engine rejects (the clock moved back past a session) shows the failed screen with its menu", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("before the last session");
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
});

test("the clock moving back past a session while the app sits in the background: an error, the menu stays, no blank page", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await expect(dayTitle(page)).toHaveText("Done for today");
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("alert")).toContainText("before the last session");
  await expect(page.getByRole("button", { name: /^Start workout/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
});

test("an import on an open workout after the clock moved back lands on This Week with the engine's error", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await openWorkout(page);
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.getByRole("button", { name: "Menu" }).click();
  const backup = { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T12:00:00.000Z", sessions: [sessionOn("2026-01-05", "C")] };
  await page.getByTestId("import-file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await expect(weekHeading(page)).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("before the last session");
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
  expect((await savedHistory(page)).map((x) => x.date)).toEqual(["2026-01-08", "2026-01-05"]);
});

test("Start workout after the clock moved back, with the page still in view: This Week shows the engine's error", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.getByRole("button", { name: /^Start workout/ }).click();
  await expect(page.getByRole("alert")).toContainText("before the last session");
  await expect(page.getByRole("button", { name: /^Start workout/ })).toHaveCount(0);
});

test("an import that lands while the first set is saving, after the clock moved back, keeps the workout and its set", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await openWorkout(page);
  await holdWrites(page, "state");
  await weightInput(page).fill("40");
  await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T12:00:00.000Z", sessions: [sessionOn("2026-01-05", "C")] });
  await releaseWrites(page);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(page.getByText(/^session [ABC]/)).toBeVisible();
});

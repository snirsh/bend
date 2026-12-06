import { expect, test, type Page } from "@playwright/test";
import {
  finishEarly,
  HISTORY_SESSIONS,
  mockServer,
  openPreview,
  openWeek,
  openProgress,
  openWorkout,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  sessionOn,
  tab,
  tabBar,
  trainerFeed,
  trainerNote,
  weekHeading,
} from "./helpers.ts";

// PREVIEW_DAY is Wednesday 2026-01-07. PREVIEW_SESSIONS has A on Monday, so B is next in the second tile.
const current = (page: Page) => tabBar(page).locator('[aria-current="page"]');
const slot = (page: Page, name: string) => page.getByRole("button", { name: `${name}, preview`, exact: true });
const back = (page: Page) => page.getByRole("button", { name: "This week", exact: true });

test("each tab opens its screen with focus on its heading, and is the current tab there; a past session counts as History", async ({ page }) => {
  // HISTORY_SESSIONS logs A then B on Monday, so C is next.
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await expect(current(page)).toHaveText("Today");

  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Start this workout" })).toBeVisible();
  await expect(current(page)).toHaveText("Up next");

  await tab(page, "History").click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeFocused();
  await expect(current(page)).toHaveText("History");

  await page.getByRole("button", { name: "Jan 5, Session A, 8 sets", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  await expect(current(page)).toHaveText("History");

  await tab(page, "Today").click();
  await expect(weekHeading(page)).toBeFocused();
  await expect(current(page)).toHaveText("Today");
  await expect(current(page)).toHaveCount(1);
});

test("a preview of a session other than the next has no current tab, and Up next from it opens the next session as its tile does", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  for (const name of ["Session A, Done · Mon 5", "Session C, Open"]) {
    await openPreview(page, name);
    await expect(tabBar(page)).toBeVisible();
    await expect(current(page)).toHaveCount(0);
    await back(page).click();
  }
  await openPreview(page, "Session C, Open");
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeFocused();
  await expect(current(page)).toHaveText("Up next");
  await back(page).click();
  await expect(slot(page, "Session B, Next")).toBeFocused();
});

test("the current tab does nothing: focus stays on it", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await tab(page, "Today").focus();
  await page.keyboard.press("Enter");
  await expect(tab(page, "Today")).toBeFocused();
  await expect(weekHeading(page)).toBeVisible();
});

test("with every tile done, Up next opens the next session and Back returns to This Week with its heading focused", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, [sessionOn("2026-01-04", "A"), sessionOn("2026-01-05", "B"), sessionOn("2026-01-06", "C")]);
  await expect(page.locator('.slot[data-state="done"]')).toHaveCount(3);
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeFocused();
  await expect(current(page)).toHaveText("Up next");
  await back(page).click();
  await expect(weekHeading(page)).toBeFocused();
});

/** Moves the clock back to Wednesday while This Week is open, as after a time zone change; it shows again on the next show. */
const clockBackToWednesday = async (page: Page) => {
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("alert")).toContainText("before the last session");
};

test("after the clock moved back past a session, Up next opens the first tile still to do, and is off once every tile is done", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-05", "A"), sessionOn("2026-01-08", "B")]);
  await clockBackToWednesday(page);
  // The week ignores Thursday's B, so B is still to do on Wednesday.
  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeFocused();
  await expect(current(page)).toHaveText("Up next");
  await back(page).click();
  await expect(slot(page, "Session B, Next")).toBeFocused();

  await openWeek(page, "2026-01-08", [sessionOn("2026-01-04", "A"), sessionOn("2026-01-05", "B"), sessionOn("2026-01-06", "C"), sessionOn("2026-01-08", "A")]);
  await clockBackToWednesday(page);
  await expect(tab(page, "Up next")).toBeDisabled();
  await expect(tab(page, "Today")).toBeEnabled();
});

test("a history the engine rejects on load shows the failed screen without the bar", async ({ page }) => {
  await openWeek(page, "2026-01-08", [sessionOn("2026-01-08", "A")]);
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("before the last session");
  await expect(page.getByText("could not open storage", { exact: true })).toBeVisible();
  await expect(tabBar(page)).toHaveCount(0);
});

test("the bar hides in a workout and on the finished screen, and comes back on This Week", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await expect(tabBar(page)).toBeVisible();
  await openWorkout(page);
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
  await expect(tabBar(page)).toHaveCount(0);
  await finishEarly(page);
  await expect(tabBar(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(weekHeading(page)).toBeVisible();
  await expect(tabBar(page)).toBeVisible();
});

test("the bar hides on sign-in and on passkey setup, and shows once you continue on this device", async ({ page }) => {
  await mockServer(page, "unregistered");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Set up your passkey" })).toBeVisible();
  await expect(tabBar(page)).toHaveCount(0);

  await page.unrouteAll();
  await mockServer(page, "signed-out");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(tabBar(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(weekHeading(page)).toBeVisible();
  await expect(tabBar(page)).toBeVisible();
});

test("the bar covers nothing: at the foot of This Week, the footer link sits above it", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const credit = (await page.getByRole("link", { name: "made by Snir Sharristh" }).boundingBox())!;
  const bar = (await tabBar(page).boundingBox())!;
  expect(credit.y + credit.height).toBeLessThanOrEqual(bar.y);
});

test("at 1280 px the bar lines up with the 430 px app column", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  const bar = (await tabBar(page).boundingBox())!;
  const column = (await page.locator(".app").boundingBox())!;
  expect(bar.x).toBe(column.x);
  expect(bar.width).toBe(column.width);
  expect(bar.y + bar.height).toBe(800);
});

/** The labels of focused controls the tab bar overlaps while Tab walks the page, the bar's own buttons aside. */
const coveredWhileTabbing = async (page: Page, presses: number) => {
  const covered = new Set<string>();
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    const name = await page.evaluate(() => {
      const el = document.activeElement;
      const bar = document.querySelector(".tabbar");
      if (!(el instanceof HTMLElement) || !bar || el === document.body || bar.contains(el)) return null;
      const box = el.getBoundingClientRect();
      // Under 1 px is subpixel rounding at the foot of the page, not a covered control.
      return box.bottom - bar.getBoundingClientRect().top >= 1 ? (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() : null;
    });
    if (name) covered.add(name);
  }
  return [...covered];
};

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`at ${viewport.width}x${viewport.height}, Tab never leaves a focused control under the bar on This Week, a preview or Progress`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockServer(page, "signed-in", trainerFeed(trainerNote("n1", "2026-01-06", "Line one\nLine two\nLine three", { letter: "B" })));
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    expect(await coveredWhileTabbing(page, 20)).toEqual([]);
    await openPreview(page, "Session B, Next");
    expect(await coveredWhileTabbing(page, 20)).toEqual([]);
    await tab(page, "History").click();
    // The review answers late and grows the page, so tab once it has settled.
    await expect(page.getByRole("region", { name: "Trainer review" }).getByRole("status")).toHaveText(/^The review could not load\./);
    expect(await coveredWhileTabbing(page, 30)).toEqual([]);
  });
}

test("back from an old session focuses its row clear of the bar", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const sessions = page.getByRole("region", { name: "Sessions", exact: true });
  await sessions.getByRole("button", { name: "Show all 14 sessions" }).click();
  const row = sessions.getByRole("button", { name: "Nov 17, 2025, Session A, 6 sets", exact: true });
  await row.click();
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await expect(row).toBeFocused();
  const [rowBox, barBox] = [await row.boundingBox(), await tabBar(page).boundingBox()];
  expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(barBox!.y + 1);
});

test("a tab picked at the foot of a long screen opens the next one at its top, heading in view", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  const toFoot = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await toFoot();
  await tab(page, "History").click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeFocused();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeInViewport();
  await toFoot();
  await tab(page, "Today").click();
  await expect(weekHeading(page)).toBeFocused();
  await expect(weekHeading(page)).toBeInViewport();
});

test("in forced colors the next dot, the current tab's underline and the Start pill's edge still show", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  const seen = await page.evaluate(() => {
    const canvas = getComputedStyle(document.body).backgroundColor;
    const dot = getComputedStyle(document.querySelector('.slot[data-state="next"] .dot')!).backgroundColor;
    const underline = getComputedStyle(document.querySelector('.tab[aria-current="page"]')!, "::after").backgroundColor;
    const start = getComputedStyle(document.querySelector(".btn-primary")!);
    return { dot: dot !== canvas, underline: underline !== canvas, edge: start.borderTopStyle !== "none" && start.borderTopColor !== canvas };
  });
  expect(seen).toEqual({ dot: true, underline: true, edge: true });
});

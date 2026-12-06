import { expect, test, type Page } from "@playwright/test";
import {
  expectVisibleFocus,
  HISTORY_SESSIONS,
  mockServer,
  openProgress,
  openWeek,
  PREVIEW_DAY,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  progressBody,
  weekHeading,
} from "./helpers.ts";

const sessions = (page: Page) => page.getByRole("region", { name: "Sessions", exact: true });
const rows = (page: Page) => sessions(page).getByRole("listitem").getByRole("button");
const row = (page: Page, name: string) => sessions(page).getByRole("button", { name, exact: true });
const backToProgress = (page: Page) => page.getByRole("button", { name: "Progress", exact: true });

const expectRows = async (page: Page, names: readonly string[]) => {
  await expect(rows(page)).toHaveCount(names.length);
  for (const [i, name] of names.entries()) await expect(rows(page).nth(i)).toHaveAccessibleName(name);
};

const setTable = (page: Page, exercise: string) => page.getByRole("table", { name: exercise }).getByRole("row");

test("Sessions lists every logged session newest first, the later of two on one day first, with its date and set count", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await expectRows(page, ["Jan 5, Session B, 1 set", "Jan 5, Session A, 8 sets", "Dec 30, 2025, Session C, 2 sets"]);
  await expect(rows(page).nth(2)).toContainText("Dec 30, 2025");
  await expect(rows(page).nth(1)).toContainText("8 sets");
});

test("a session opens with every exercise and every set, and the way back lands on its row in Progress", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await row(page, "Jan 5, Session A, 8 sets").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeFocused();
  await expect(page.getByText("Jan 5 · 8 sets · 3 moves", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Smith squat", "Chest supported row", "Bench press"]);
  for (const header of ["Set", "Weight in kg", "Reps", "RIR"]) {
    await expect(page.getByRole("table", { name: "Smith squat" }).getByRole("columnheader", { name: header, exact: true })).toBeVisible();
  }
  const cells = async (exercise: string) => (await setTable(page, exercise).all()).slice(1).map((r) => r.getByRole("cell"));
  const expected: Record<string, string[][]> = {
    "Smith squat": [
      ["80", "8", "2"],
      ["82.5", "6", "1"],
      ["77.5", "9", "3"],
    ],
    "Chest supported row": [
      ["60", "10", "2"],
      ["62.5", "8", "0"],
      ["60", "9", "1"],
    ],
    "Bench press": [
      ["60", "8", "2"],
      ["60", "7", "5"],
    ],
  };
  for (const [exercise, sets] of Object.entries(expected)) {
    const body = await cells(exercise);
    expect(body).toHaveLength(sets.length);
    for (const [i, set] of sets.entries()) {
      await expect(
        setTable(page, exercise)
          .nth(i + 1)
          .getByRole("rowheader"),
      ).toHaveText(String(i + 1));
      await expect(body[i]!).toHaveText(set);
    }
  }
  await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
  await backToProgress(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await expect(row(page, "Jan 5, Session A, 8 sets")).toBeFocused();
  await expect(row(page, "Jan 5, Session A, 8 sets")).toBeInViewport();
});

test("a rough night says so under the session's title", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await row(page, "Jan 5, Session B, 1 set").click();
  await expect(page.getByText("Jan 5 · 1 set · 1 move · rough night", { exact: true })).toBeVisible();
});

test("a fresh app says no sessions yet", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY);
  await openProgress(page);
  await expect(sessions(page)).toHaveText(/No sessions logged yet\. Finish a workout and it shows here, set by set\./);
  await expect(rows(page)).toHaveCount(0);
});

test("a long history shows the newest 10 until Show all, which moves focus to the first row it adds", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(rows(page)).toHaveCount(10);
  await expect(rows(page).first()).toHaveAccessibleName("Jan 5, Session B, 4 sets");
  await expect(rows(page).last()).toHaveAccessibleName("Nov 28, 2025, Session B, 6 sets");
  await sessions(page).getByRole("button", { name: "Show all 14 sessions" }).click();
  await expect(rows(page)).toHaveCount(14);
  await expect(rows(page).nth(10)).toBeFocused();
  await expect(rows(page).last()).toHaveAccessibleName("Nov 17, 2025, Session A, 6 sets");
  await expect(sessions(page).getByRole("button", { name: /^Show all/ })).toHaveCount(0);

  await row(page, "Nov 19, 2025, Session B, 6 sets").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  await backToProgress(page).click();
  await expect(rows(page)).toHaveCount(14);
  await expect(row(page, "Nov 19, 2025, Session B, 6 sets")).toBeFocused();
  await expect(row(page, "Nov 19, 2025, Session B, 6 sets")).toBeInViewport();
});

test("signed in, opening a session and coming back reads the review once for the visit, and keeps it on screen", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (r) => r.url().includes("/api/progress") && reads.push(r.url()));
  await mockServer(page, "signed-in", undefined, progressBody());
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await expect(page.getByText("Good start to the week.")).toBeVisible();
  await row(page, "Jan 5, Session A, 8 sets").click();
  await backToProgress(page).click();
  await expect(page.getByText("Good start to the week.")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(reads).toHaveLength(1);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await openProgress(page);
  await expect.poll(() => reads.length).toBe(2);
});

test("offline, the list and a session open from this device", async ({ page, context }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await context.setOffline(true);
  await openProgress(page);
  await row(page, "Dec 30, 2025, Session C, 2 sets").click();
  await expect(page.getByText("Dec 30, 2025 · 2 sets · 1 move", { exact: true })).toBeVisible();
  await backToProgress(page).click();
  await expect(row(page, "Dec 30, 2025, Session C, 2 sets")).toBeFocused();
  await context.setOffline(false);
});

test("signed out, the list and a session open from this device", async ({ page }) => {
  await mockServer(page, "signed-out");
  await openWeek(page, PREVIEW_DAY);
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByTestId("import-file").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T10:00:00.000Z", sessions: HISTORY_SESSIONS })),
  });
  await expect(page.getByRole("status").filter({ hasText: "Imported" })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await openProgress(page);
  await row(page, "Jan 5, Session B, 1 set").click();
  await expect(page.getByRole("table", { name: "Smith squat" }).getByRole("cell")).toHaveText(["70", "5", "4"]);
});

test("by keyboard: Tab to a session, Enter opens it, back lands on the row, each stop with a visible focus ring", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  const target = row(page, "Jan 5, Session A, 8 sets");
  for (let i = 0; i < 12 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page);
  }
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeFocused();
  for (let i = 0; i < 4 && !(await backToProgress(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Shift+Tab");
    await expectVisibleFocus(page);
  }
  await expect(backToProgress(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(target).toBeFocused();
  await expectVisibleFocus(page);
});

test("each session row is at least a 44 px target", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  for (const button of await rows(page).all()) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
});

test("at 320 px, the list and a session fit the width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const longId = "SingleArmCableLateralRaiseBehindBack";
  await openWeek(page, PREVIEW_DAY, [
    ...HISTORY_SESSIONS,
    {
      date: "2026-01-06",
      letter: "C",
      tags: ["rough-night"],
      exercises: [{ exerciseId: longId, sets: [{ weight: 112.5, reps: 12, rir: 10 }] }],
    },
  ]);
  await openProgress(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await row(page, "Jan 6, Session C, 1 set").click();
  await expect(page.getByRole("heading", { level: 2, name: longId })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("a session opens at the top of the page, wherever Progress was scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await row(page, "Dec 16, 2025, Session B, 6 sets").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await row(page, "Dec 16, 2025, Session B, 6 sets").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(400);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("a double tap on Show all shows every session and opens none", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await sessions(page).getByRole("button", { name: "Show all 14 sessions" }).dblclick();
  await expect(rows(page)).toHaveCount(14);
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
});

test("a double tap on Back in a session returns to Progress, not past it", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await row(page, "Jan 5, Session A, 8 sets").click();
  await backToProgress(page).dblclick();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await expect(row(page, "Jan 5, Session A, 8 sets")).toBeFocused();
  expect(await page.evaluate(() => String(getSelection()))).toBe("");
});

test("a triple tap on Back in a session returns to Progress, not past it", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await row(page, "Jan 5, Session A, 8 sets").click();
  await backToProgress(page).click({ clickCount: 3 });
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await expect(row(page, "Jan 5, Session A, 8 sets")).toBeFocused();
});

test("a tap the browser counts as a new one acts at once, even on the spot of the tap that swapped the screen", async ({ page }) => {
  // Tall enough that the row Progress returns to is in view, so the way back does not scroll the back control away.
  await page.setViewportSize({ width: 390, height: 1100 });
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await openProgress(page);
  await row(page, "Jan 5, Session A, 8 sets").click();
  const back = (await backToProgress(page).boundingBox())!;
  await page.mouse.click(back.x + back.width / 2, back.y + back.height / 2);
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await page.mouse.click(back.x + back.width / 2, back.y + back.height / 2);
  await expect(weekHeading(page)).toBeVisible();
});

import { expect, test, type Page } from "@playwright/test";
import { CHECKINS, mockServer, openProgress, openWeek, PROGRESS_DAY, PROGRESS_SESSIONS, progressBody, weekHeading } from "./helpers.ts";

const section = (page: Page, name: string) => page.getByRole("region", { name });
const lift = (page: Page, name: string) => section(page, "Lifts").getByRole("radio", { name: new RegExp(`^${name},`) });
const REVIEW_SIGNED_IN = "No review yet. When your trainer writes a week note or changes the plan, it shows here.";
const REVIEW_LOADING = "Loading your trainer’s review…";
const REVIEW_FAILED = "The review could not load. It tries again when you reopen Progress or come back online.";
const REVIEW_SIGNED_OUT = "Sign in to see your trainer’s review.";
const REVIEW_LOCAL = "Your trainer’s review shows here when you’re signed in and online.";

const focusRing = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });

test("Progress opens from This Week and the back control returns, focus landing on each screen's heading", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY);
  await page.getByRole("button", { name: "Progress" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeFocused();
  await expect(page.getByText("progress", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "This week" }).click();
  await expect(weekHeading(page)).toBeFocused();
});

test("the lifts: the most recent first, arrow keys pick another, which shows its latest top set, change, best and points", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(page.getByText("14 sessions on this device")).toBeVisible();
  const lifts = section(page, "Lifts");
  await expect(lifts.getByRole("radio")).toHaveCount(3);
  await expect(lifts.locator(".lift-name")).toHaveText(["Chest supported row", "Smith squat", "Bench press"]);
  await expect(lift(page, "Chest supported row")).toBeChecked();
  const detail = lifts.locator(".lift-detail");
  await expect(detail.locator(".figure").getByText("65 × 11", { exact: true })).toBeVisible();
  await expect(detail.getByText("Jan 5 · same weight, +1 rep")).toBeVisible();
  await expect(detail.getByText("Best 65 × 11 · Jan 5")).toBeVisible();

  await lift(page, "Chest supported row").focus();
  await page.keyboard.press("ArrowDown");
  await expect(lift(page, "Smith squat")).toBeChecked();
  await expect(lift(page, "Smith squat")).toBeFocused();
  await expect(detail).toHaveCount(1);
  await expect(detail.getByText("82.5 × 8", { exact: true })).toBeVisible();
  await expect(detail.getByText("Jan 5 · −2.5 kg")).toBeVisible();
  // 85 × 6 first on Dec 27, and again on Dec 29: the best is when it was first reached.
  await expect(detail.getByText("Best 85 × 6 · Dec 27")).toBeVisible();
  const table = detail.getByRole("table", { name: "Smith squat, top set per session" });
  await expect(table.getByRole("row")).toHaveCount(13);
  await expect(table.getByRole("row").nth(1).getByRole("cell")).toHaveText(["Nov 24", "75", "8"]);
  await expect(table.getByRole("row").last().getByRole("cell")).toHaveText(["Jan 5", "82.5", "8"]);

  await page.keyboard.press("ArrowDown");
  await expect(lift(page, "Bench press")).toBeChecked();
  await expect(detail.getByText("Dec 29 · same as last time")).toBeVisible();

  // A tap anywhere on a row picks it.
  await lifts.locator(".lift", { hasText: "Chest supported row" }).click({ position: { x: 300, y: 22 } });
  await expect(lift(page, "Chest supported row")).toBeChecked();
  await expect(detail.getByText("Jan 5 · same weight, +1 rep")).toBeVisible();
});

test("picking a lower lift keeps its row under the finger while the detail above closes, by tap and by arrow key", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(section(page, "Sleep")).toBeVisible();
  const row = (name: string) => section(page, "Lifts").locator(".lift", { hasText: name });
  const top = (name: string) => row(name).evaluate((el) => el.getBoundingClientRect().top);
  // Each row sits high enough that the page has room to scroll back by the closing detail's height.
  await row("Smith squat").evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 120));
  const before = await top("Smith squat");
  await row("Smith squat").click({ position: { x: 300, y: 22 } });
  await expect(lift(page, "Smith squat")).toBeChecked();
  expect(Math.abs((await top("Smith squat")) - before)).toBeLessThanOrEqual(1);

  await row("Bench press").evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 200));
  const byKey = await top("Bench press");
  await page.keyboard.press("ArrowDown");
  await expect(lift(page, "Bench press")).toBeChecked();
  expect(Math.abs((await top("Bench press")) - byKey)).toBeLessThanOrEqual(1);
});

test("at the top of the page, a picked lower lift moves up only by what the page cannot scroll back and stays in view with its detail", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const row = section(page, "Lifts").locator(".lift", { hasText: "Bench press" });
  const before = await row.evaluate((el) => el.getBoundingClientRect().top);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await row.click({ position: { x: 300, y: 22 } });
  await expect(lift(page, "Bench press")).toBeChecked();
  const after = await row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom };
  });
  expect(after.top).toBeLessThan(before);
  expect(after.top).toBeGreaterThanOrEqual(0);
  expect(after.bottom).toBeLessThanOrEqual(844);
  await expect(section(page, "Lifts").locator(".lift-detail")).toBeInViewport();
});

test("at 320 px a long lift id breaks inside its row and never runs over the latest set or out of the card", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const longId = "SingleArmCableLateralRaiseBehindBack";
  await openWeek(page, PROGRESS_DAY, [{ date: "2026-01-05", letter: "A", tags: [], exercises: [{ exerciseId: longId, sets: [{ weight: 12.5, reps: 12, rir: 2 }] }] }]);
  await openProgress(page);
  const row = section(page, "Lifts").locator(".lift", { hasText: longId });
  const box = async (selector: string) => (await row.locator(selector).boundingBox())!;
  const [name, value, card] = [await box(".lift-name"), await box(".last"), (await section(page, "Lifts").locator(".lifts").boundingBox())!];
  const nameRight = await row.locator(".lift-name").evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return Math.max(...[...range.getClientRects()].map((r) => r.right));
  });
  expect(nameRight).toBeLessThanOrEqual(value.x);
  expect(name.x + name.width).toBeLessThanOrEqual(value.x);
  expect(value.x + value.width).toBeLessThanOrEqual(card.x + card.width);
  await expect(row.locator(".last")).toHaveText("12.5 × 12");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("sessions per week: Sunday to Saturday, the last 8 weeks, this week so far", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const weeks = section(page, "Sessions per week").getByRole("list", { name: "Last 8 weeks" }).getByRole("listitem");
  await expect(weeks.locator(".sr")).toHaveText([
    "Week of Nov 16: 2 sessions",
    "Week of Nov 23: 3 sessions",
    "Week of Nov 30: 1 session",
    "Week of Dec 7: 0 sessions",
    "Week of Dec 14: 2 sessions",
    "Week of Dec 21: 4 sessions",
    "Week of Dec 28: 1 session",
    "This week, from Jan 4: 1 session so far",
  ]);
  await expect(section(page, "Sessions per week").getByText("3 slots a week. 2 is a full week.")).toBeVisible();
});

test("a fresh app shows each section's empty state", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY);
  await openProgress(page);
  await expect(page.getByText("0 sessions on this device")).toBeVisible();
  await expect(section(page, "Lifts")).toHaveText(/No lifts logged yet\. Finish a workout and its top sets show here\./);
  await expect(section(page, "Sessions per week").getByText("No sessions yet.")).toBeVisible();
  // No server answers here, so the app runs on this device alone and the menu offers no Sign in.
  await expect(section(page, "Trainer review").getByText(REVIEW_LOCAL)).toBeVisible();
  await expect(section(page, "Bodyweight")).toHaveCount(0);
  await expect(section(page, "Sleep")).toHaveCount(0);
});

test("the weeks chart keeps its height when history arrives, and an import on Progress shows at once", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY);
  await openProgress(page);
  const card = section(page, "Sessions per week");
  const before = await card.boundingBox();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByTestId("import-file").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T10:00:00.000Z", sessions: PROGRESS_SESSIONS })),
  });
  await expect(page.getByRole("status").filter({ hasText: "Imported 14 sessions" })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(section(page, "Sessions per week").getByRole("listitem")).toHaveCount(8);
  expect((await card.boundingBox())!.height).toBe(before!.height);
});

for (const [state, review] of [
  ["signed-out", REVIEW_SIGNED_OUT],
  ["unprovisioned", REVIEW_LOCAL],
] as const) {
  test(`${state}, lifts and weeks show from this device, the review says what it waits for, and the server is not asked`, async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (r) => r.url().includes("/api/progress") && asked.push(r.url()));
    await mockServer(page, state, undefined, progressBody());
    await openWeek(page, PROGRESS_DAY);
    if (state === "signed-out") await page.getByRole("button", { name: "Continue on this device" }).click();
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByTestId("import-file").setInputFiles({
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T10:00:00.000Z", sessions: PROGRESS_SESSIONS })),
    });
    await expect(page.getByRole("status").filter({ hasText: "Imported" })).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await openProgress(page);
    await expect(section(page, "Lifts").getByRole("radio")).toHaveCount(3);
    await expect(section(page, "Sessions per week").getByRole("listitem")).toHaveCount(8);
    await expect(section(page, "Trainer review").getByText(review)).toBeVisible();
    if (state === "signed-out") {
      await page.getByRole("button", { name: "Menu" }).click();
      await expect(page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "Sign in" })).toBeVisible();
    }
    expect(asked).toEqual([]);
  });
}

test("opened offline, the server cannot be reached: the review says it waits to be signed in and online, not to sign in", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(section(page, "Lifts").getByRole("radio")).toHaveCount(3);
  await expect(section(page, "Trainer review").getByText(REVIEW_LOCAL)).toBeVisible();
  await expect(section(page, "Trainer review").getByText(REVIEW_SIGNED_OUT)).toHaveCount(0);
});

test("offline, lifts and weeks show from this device and the review could not load, then fills once the device is back online", async ({ page, context }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  const signedIn = page.waitForResponse("**/api/me");
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await signedIn;
  await context.setOffline(true);
  await openProgress(page);
  await expect(section(page, "Lifts").getByRole("radio")).toHaveCount(3);
  await expect(section(page, "Sessions per week").getByRole("listitem")).toHaveCount(8);
  await expect(section(page, "Trainer review").getByRole("status")).toHaveText(REVIEW_FAILED);
  await context.setOffline(false);
  await expect(section(page, "Trainer review").getByRole("listitem")).toHaveCount(3);
});

test("reopening Progress shows the last answer at once, then the new one when it lands", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const items = section(page, "Trainer review").getByRole("listitem");
  await expect(items).toHaveCount(3);
  await page.getByRole("button", { name: "This week" }).click();

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/progress", async (route) => {
    await held;
    await route.fulfill({ json: { ...progressBody(), revisions: [] } });
  });
  // Once the new read is asked, the screen has settled on what it shows until the answer lands.
  const asked = page.waitForRequest("**/api/progress");
  await openProgress(page);
  await asked;
  await expect(items).toHaveCount(3);
  release();
  await expect(items).toHaveCount(1);
});

/** Holds GET /api/progress until the returned function answers it with `status` and `json`. */
const holdProgress = async (page: Page) => {
  let answer: (status: number, json: unknown) => void = () => {};
  const answered = new Promise<{ status: number; json: unknown }>((resolve) => (answer = (status, json) => resolve({ status, json })));
  await page.route("**/api/progress", async (route) => route.fulfill(await answered));
  return answer;
};

test("while the first read is out the review says it is loading, never that there is none, in the same place", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  const answer = await holdProgress(page);
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  const asked = page.waitForRequest("**/api/progress");
  await openProgress(page);
  await asked;
  const review = section(page, "Trainer review");
  await expect(review.getByRole("status")).toHaveText(REVIEW_LOADING);
  await expect(review.getByText(REVIEW_SIGNED_IN)).toHaveCount(0);
  const top = await review.getByRole("status").boundingBox();
  answer(200, { revisions: [], weekNotes: [], checkins: [] });
  await expect(review.getByRole("status")).toHaveText(REVIEW_SIGNED_IN);
  await expect(review.getByText(REVIEW_LOADING)).toHaveCount(0);
  expect((await review.getByRole("status").boundingBox())!.y).toBe(top!.y);
});

test("reopened with a review loaded, it stays while the next read is out and after that read fails", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const review = section(page, "Trainer review");
  await expect(review.getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "This week" }).click();

  const answer = await holdProgress(page);
  const asked = page.waitForRequest("**/api/progress");
  await openProgress(page);
  await asked;
  await expect(review.getByRole("listitem")).toHaveCount(3);
  await expect(review.getByText(REVIEW_LOADING)).toHaveCount(0);
  const failed = page.waitForResponse("**/api/progress");
  answer(500, { error: "internal error" });
  expect((await failed).status()).toBe(500);
  // Nothing changes on screen after a failed refresh, so give the answer two frames to render before looking.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(review.getByText(REVIEW_FAILED)).toHaveCount(0);
  await expect(review.getByRole("listitem")).toHaveCount(3);
});

test("the review: the current plan's reason, then week notes and plan changes newest first, as plain text", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const review = section(page, "Trainer review");
  await expect(review.getByRole("heading", { name: "Current plan" })).toBeVisible();
  await expect(review.locator(".plan-now p")).toHaveText("Starting plan: full body A/B/C.");
  const items = review.getByRole("listitem");
  await expect(items.locator(".kicker")).toHaveText(["Plan proposed from Jan 11 · Trainer", "Week of Jan 4 · Trainer", "Plan active · App · current"]);
  // The current plan's reason shows once, above: its own entry is a line without it.
  await expect(items.locator("p")).toHaveText(["Add a third training day.\nKeep Thursday optional.", "Good start to the week."]);
  await expect(review.getByText("Starting plan: full body A/B/C.")).toHaveCount(1);
  await expect(items.locator("time")).toHaveText(["Jan 6", "Jan 4", "Nov 15"]);
  expect(
    await items
      .first()
      .locator("p")
      .evaluate((p) => getComputedStyle(p).whiteSpace),
  ).toBe("pre-line");
  // Nothing to answer here: the screen reads, it does not write.
  await expect(review.getByRole("button")).toHaveCount(0);
});

test("check-ins show a section only for a value they carry: bodyweight alone shows no Sleep", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS.map((c) => ({ ...c, sleepHours: null })) }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  const bodyweight = section(page, "Bodyweight");
  await expect(bodyweight.locator(".figure")).toHaveText("72.4 kg");
  await expect(bodyweight.getByRole("table", { name: "Bodyweight by day" }).getByRole("row")).toHaveCount(6);
  await expect(section(page, "Sleep")).toHaveCount(0);
});

test("with sleep and bodyweight, both sections show, below the sessions and the review", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(section(page, "Sleep").locator(".figure")).toHaveText("7.5 h");
  await expect(page.locator("main section h2")).toHaveText(["Lifts", "Sessions per week", "Sessions", "Trainer review", "Bodyweight", "Sleep"]);
});

test("a server error says the review could not load, not that there is none, and lifts and weeks stay", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody());
  await page.route("**/api/progress", (route) => route.fulfill({ status: 500, json: { error: "internal error" } }));
  const answered = page.waitForResponse("**/api/progress");
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  expect((await answered).status()).toBe(500);
  await expect(section(page, "Trainer review").getByRole("status")).toHaveText(REVIEW_FAILED);
  await expect(section(page, "Trainer review").getByText(REVIEW_SIGNED_IN)).toHaveCount(0);
  await expect(section(page, "Lifts").getByRole("radio")).toHaveCount(3);
});

test("at 320 px wide, with every section full, nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(section(page, "Sleep")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("by keyboard: Tab from This Week to Progress, Enter, arrows across the lifts, back, with a visible focus ring at each stop", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await page.locator("body").focus();
  const button = page.getByRole("button", { name: "Progress" });
  for (let i = 0; i < 4 && !(await button.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  expect(await focusRing(page)).toMatchObject({ style: "solid", width: 2 });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(lift(page, "Chest supported row")).toBeFocused();
  expect(await focusRing(page)).toMatchObject({ style: "solid", width: 2 });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(lift(page, "Bench press")).toBeChecked();
  await page.keyboard.press("ArrowUp");
  await expect(lift(page, "Smith squat")).toBeChecked();
  expect(await focusRing(page)).toMatchObject({ style: "solid", width: 2 });

  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "This week" })).toBeFocused();
  expect(await focusRing(page)).toMatchObject({ style: "solid", width: 2 });
  await page.keyboard.press("Enter");
  await expect(weekHeading(page)).toBeFocused();
});

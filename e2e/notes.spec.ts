import { expect, test, type Page } from "@playwright/test";
import { mockServer, openWeek, openWorkout, trainerFeed, trainerNote } from "./helpers.ts";

// Sunday 2026-01-04 with nothing logged: session A is next.
const SUNDAY = "2026-01-04";

const notesCard = (page: Page) => page.getByRole("region", { name: "Trainer notes" });
const EMPTY = "No notes yet. Notes from your trainer will show here.";

// The fixtures stamp createdAt at UTC noon. noteDay is local, so pin the browser and the fixed clock to UTC noon on SUNDAY.
test.use({ timezoneId: "UTC" });
const noonUtc = new Date(`${SUNDAY}T12:00:00.000Z`);
const openNotesWeek = (page: Page) => openWeek(page, SUNDAY, [], noonUtc);

test("the notes for the next session and this week show on This Week and at the end of the workout, newest first", async ({ page }) => {
  await mockServer(
    page,
    "signed-in",
    trainerFeed(
      trainerNote("b", "2026-01-04", "Session B only.", { letter: "B" }),
      trainerNote("a", "2026-01-03", "Slow the squat down.\nThree seconds on the way down."),
      trainerNote("week", "2026-01-02", "Two sessions this week is plenty.", { kind: "week", letter: null, weekStart: "2026-01-04" }),
      trainerNote("last-week", "2026-01-01", "Last week's note.", { kind: "week", letter: null, weekStart: "2025-12-28" }),
      trainerNote("mine", "2026-01-04", "A note Snir wrote.", { author: "snir" }),
    ),
  );
  await openNotesWeek(page);
  const items = notesCard(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.locator("p")).toHaveText(["Slow the squat down.\nThree seconds on the way down.", "Two sessions this week is plenty."]);
  await expect(items.locator("time")).toHaveText(["Jan 3", "Jan 2"]);
  // The line break is kept on screen, not folded into one line.
  expect(
    await items
      .first()
      .locator("p")
      .evaluate((p) => getComputedStyle(p).whiteSpace),
  ).toBe("pre-line");
  await expect(page.getByText(EMPTY)).toHaveCount(0);

  await openWorkout(page);
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
  await expect(notesCard(page).locator("p")).toHaveText(["Slow the squat down.\nThree seconds on the way down.", "Two sessions this week is plenty."]);
  // Last in the page, so a late answer moves nothing above it.
  await expect(page.locator("main > :last-child")).toHaveAccessibleName("Trainer notes");
});

test("a body that looks like HTML shows as the text it is", async ({ page }) => {
  await mockServer(page, "signed-in", trainerFeed(trainerNote("html", "2026-01-03", "<b>hi</b> <img src=x onerror=alert(1)>")));
  await openNotesWeek(page);
  await expect(notesCard(page).getByText("<b>hi</b> <img src=x onerror=alert(1)>", { exact: true })).toBeVisible();
  await expect(notesCard(page).locator("b, img")).toHaveCount(0);
});

test("a feed that is not there yet keeps the empty copy on This Week and adds nothing to the workout", async ({ page }) => {
  await mockServer(page, "signed-in");
  const feed = page.waitForResponse("**/api/trainer/feed");
  await openNotesWeek(page);
  expect((await feed).status()).toBe(404);
  await expect(notesCard(page).getByText(EMPTY)).toBeVisible();
  await openWorkout(page);
  await expect(notesCard(page)).toHaveCount(0);
});

test("signed out, the feed is never asked for and This Week keeps the empty copy", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("/api/trainer/") && asked.push(r.url()));
  await mockServer(page, "signed-out", trainerFeed(trainerNote("a", "2026-01-03", "Hidden.")));
  await openNotesWeek(page);
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(notesCard(page).getByText(EMPTY)).toBeVisible();
  expect(asked).toEqual([]);
});

test("a feed that failed while the connection dropped is read again once the device is back online", async ({ page, context }) => {
  await mockServer(page, "signed-in", trainerFeed(trainerNote("a", "2026-01-03", "Slow the squat down.")));
  let reads = 0;
  await page.route("**/api/trainer/feed", (route) => (++reads === 1 ? route.abort("internetdisconnected") : route.fallback()));
  await openNotesWeek(page);
  await expect.poll(() => reads).toBe(1);
  await expect(page.getByText(EMPTY)).toBeVisible();

  await context.setOffline(true);
  await context.setOffline(false);
  await expect(notesCard(page).locator("p")).toHaveText(["Slow the squat down."]);
  expect(reads).toBe(2);
});

test("notes on screen stay when a later read of the feed fails", async ({ page, context }) => {
  await mockServer(page, "signed-in", trainerFeed(trainerNote("a", "2026-01-03", "Slow the squat down.")));
  let reads = 0;
  await page.route("**/api/trainer/feed", (route) => (++reads === 1 ? route.fallback() : route.abort("internetdisconnected")));
  await openNotesWeek(page);
  await expect(notesCard(page).locator("p")).toHaveText(["Slow the squat down."]);

  await context.setOffline(true);
  await context.setOffline(false);
  await expect.poll(() => reads).toBe(2);
  await expect(notesCard(page).locator("p")).toHaveText(["Slow the squat down."]);
});

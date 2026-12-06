import { expect, test, type Page } from "@playwright/test";
import {
  holdWrites,
  importBackup,
  logSetButton,
  mockServer,
  mockupHistory,
  openWorkout,
  planRevision,
  releaseWrites,
  repsInput,
  savedHistory,
  savedWorkout,
  swappableFeed,
  trainerFeed,
  weightInput,
} from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

// Wednesday. The server holds Monday's A, so today is B. Every move is a dumbbell (+2 kg), 2 sets of 8-12.
const WEDNESDAY = new Date("2026-01-07T12:00:00");
const PLAN = planRevision("rev-1", "Goblet squat", "Push-up", "Dumbbell row");
const OTHER = planRevision("rev-2", "Split squat", "Inverted row");
const MONDAY_A = syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 12, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2]);

const dayList = (page: Page) => page.getByRole("region", { name: "This session" });
const move = (page: Page, name: string) =>
  dayList(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
const chips = (page: Page, name: string) => move(page, name).getByRole("list").getByRole("listitem");
const done = (page: Page) => page.locator('.pill[data-state="done"]');

/** Opens today's workout on the trainer's plan, with history the app read from the server. */
const begin = async (page: Page, feed = { ...trainerFeed(), activePlan: PLAN }) => {
  await page.clock.setFixedTime(WEDNESDAY);
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, feed);
  await serverSessions(page, [MONDAY_A]);
  await page.goto("/");
  // Read storage only once the app has opened it: an earlier read would create the database without its stores.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  // Today lists the plan's moves once the feed's answer is in, so the workout starts on it.
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openWorkout(page);
  return answer;
};

/** Logs the current set at `weight` × `reps` with the prefilled RIR, without waiting for its write. */
const logAs = async (page: Page, weight: number, reps: number) => {
  const before = await done(page).count();
  await weightInput(page).fill(String(weight));
  await repsInput(page).fill(String(reps));
  await logSetButton(page).click();
  await expect(done(page)).toHaveCount(before + 1);
};

test("the workout lists every move of the day with the engine's target from the history read from the server", async ({ page }) => {
  await begin(page);
  await expect(page.getByText(/^session B/)).toBeVisible();
  await expect(dayList(page).getByRole("listitem").filter({ hasText: /kg\s×/ })).toHaveCount(3);
  // Monday's squat topped the range, so it moves up a step; the push-up and row add a rep.
  await expect(move(page, "Goblet squat")).toContainText("26 kg × 8 × 2");
  await expect(move(page, "Push-up")).toContainText("10 kg × 10 × 2");
  await expect(move(page, "Dumbbell row")).toContainText("20 kg × 11 × 2");
  await expect(move(page, "Goblet squat")).toContainText("2 sets of 8 reps at 26 kg");
  await expect(chips(page, "Goblet squat").first()).toHaveAttribute("aria-current", "step");
  await expect(chips(page, "Goblet squat").first()).toContainText("now");
  await expect(page.locator('[aria-current="step"]')).toHaveCount(1);
});

test("a never-logged move shows its reps and sets and asks for a weight", async ({ page }) => {
  await page.clock.setFixedTime(WEDNESDAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: PLAN });
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openWorkout(page);
  await expect(move(page, "Goblet squat")).toContainText("8 × 2 · pick a weight");
  await expect(move(page, "Goblet squat")).toContainText("2 sets of 8 reps, weight to pick");
  await expect(page.getByText("pick a starting weight")).toBeVisible();
});

test("a logged set shows done, hit or miss, at once while its write is still pending", async ({ page }) => {
  await begin(page);
  await holdWrites(page, "state");
  await logAs(page, 26, 8);
  await expect(chips(page, "Goblet squat").nth(0)).toHaveText(/^Set 1, 26×826 kg, 8 reps, hit$/);
  await expect(chips(page, "Goblet squat").nth(1)).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("heading", { name: "Goblet squat · set 2 of 2" })).toBeVisible();
  await logAs(page, 26, 7);
  await expect(chips(page, "Goblet squat").nth(1)).toHaveText(/^Set 2, 26×726 kg, 7 reps, miss$/);
  // A lighter weight misses the target even with the reps.
  await logAs(page, 8, 10);
  await expect(chips(page, "Push-up").nth(0)).toHaveText(/^Set 1, 8×108 kg, 10 reps, miss$/);
  await expect(page.getByRole("heading", { name: "Push-up · set 2 of 2" })).toBeVisible();

  await releaseWrites(page);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(3);
  await page.reload();
  await expect(chips(page, "Goblet squat").nth(1)).toHaveText(/^Set 2, 26×726 kg, 7 reps, miss$/);
});

test("offline, sets log with hit or miss, and Finished shows each move's next target from the session just saved", async ({ page, context }) => {
  await begin(page);
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await context.setOffline(true);
  await logAs(page, 26, 12);
  await logAs(page, 26, 12);
  await logAs(page, 10, 10);
  await logAs(page, 10, 9);
  await logAs(page, 20, 7);
  await logAs(page, 20, 7);
  await expect(chips(page, "Push-up")).toHaveText([/^Set 1, 10×1010 kg, 10 reps, hit$/, /^Set 2, 10×910 kg, 9 reps, miss$/]);
  await expect(chips(page, "Dumbbell row")).toHaveText([/^Set 1, 20×720 kg, 7 reps, miss$/, /^Set 2, 20×720 kg, 7 reps, miss$/]);

  await page.getByRole("button", { name: "Finish session" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
  await expect(page.getByText("Saved on this device", { exact: true })).toBeVisible();
  const saved = page.getByRole("region", { name: "Logged" }).getByRole("listitem");
  // Both squat sets topped the range at RIR 2: up a step. The push-up's weakest set was 9: aim for 10. The row missed its bottom: hold.
  await expect(saved.filter({ hasText: "Goblet squat" })).toContainText("Next time 28 kg × 8 × 2");
  await expect(saved.filter({ hasText: "Push-up" })).toContainText("Next time 10 kg × 10 × 2");
  await expect(saved.filter({ hasText: "Dumbbell row" })).toContainText("Next time 20 kg × 8 × 2");
  await expect(saved.filter({ hasText: "Goblet squat" })).toContainText("2 sets of 8 reps at 28 kg");
});

test("a plan that arrives mid-workout leaves the day's list on the plan it started with, through a reload", async ({ page, context }) => {
  const answer = await begin(page);
  await logAs(page, 26, 8);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(1);

  answer({ ...trainerFeed(), activePlan: OTHER });
  await context.setOffline(true);
  await context.setOffline(false);
  await page.reload();
  await expect(chips(page, "Goblet squat").nth(0)).toHaveText(/^Set 1, 26×826 kg, 8 reps, hit$/);
  await expect(move(page, "Dumbbell row")).toContainText("20 kg × 11 × 2");
  await expect(page.getByText("Split squat")).toHaveCount(0);
});

test("a plan that arrives mid-workout leaves the list alone, and Finished projects next time on it, as Start next session runs it", async ({ page, context }) => {
  const answer = await begin(page);
  await logAs(page, 26, 12);
  // The trainer adds a third squat set.
  answer({
    ...trainerFeed(),
    activePlan: { ...PLAN, id: "rev-3", plan: { ...PLAN.plan, catalog: PLAN.plan.catalog.map((e) => (e.id === "goblet-squat" ? { ...e, sets: 3 } : e)) } },
  });
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/trainer/feed");
  await context.setOffline(true);
  await context.setOffline(false);
  await read;
  await expect(move(page, "Goblet squat")).toContainText("26 kg × 8 × 2");
  await expect(chips(page, "Goblet squat")).toHaveCount(2);

  await logAs(page, 26, 12);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Logged" }).getByRole("listitem").filter({ hasText: "Goblet squat" })).toContainText("Next time 28 kg × 8 × 3");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } });

  test("in a superset the current set moves between the pair, two quick taps log one set, and nothing in the list moves", async ({ page }) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    // Boxes relative to the list, so a set card of another height above it does not count as a shift.
    const boxes = () =>
      page.evaluate(() => {
        const top = document.querySelector(".day")!.getBoundingClientRect();
        return [...document.querySelectorAll(".day > li, .pill")].map((e) => {
          const r = e.getBoundingClientRect();
          return `${r.x - top.x},${r.y - top.y} ${r.width}×${r.height}`;
        });
      });
    const current = () => dayList(page).locator('[aria-current="step"]');
    const tap = async () => {
      const box = await logSetButton(page).boundingBox();
      if (!box) throw new Error("no Log set button");
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };

    const before = await boxes();
    await expect(current()).toHaveCount(1);
    await expect(chips(page, "Smith squat").nth(0)).toHaveAttribute("aria-current", "step");
    await tap();
    await page.waitForTimeout(80);
    await tap();
    await expect(done(page)).toHaveCount(1);
    await page.waitForTimeout(600);
    await expect(done(page)).toHaveCount(1);
    await expect(chips(page, "Chest supported row").nth(0)).toHaveAttribute("aria-current", "step");
    expect(await boxes()).toEqual(before);

    await tap();
    await expect(done(page)).toHaveCount(2);
    await expect(chips(page, "Smith squat").nth(1)).toHaveAttribute("aria-current", "step");
    await expect(current()).toHaveCount(1);
    expect(await boxes()).toEqual(before);
  });
});

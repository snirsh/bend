import { expect, test, type Page } from "@playwright/test";
import {
  allowPlanDeletes,
  failPlanDeletes,
  feedRead,
  logPrefilled,
  mockServer,
  openWeek,
  openWorkout,
  planRevision,
  savedPlanId,
  storePlan,
  swappableFeed,
  tab,
  todayCard,
  trainerFeed,
  trainerNote,
} from "./helpers.ts";

// Monday 2026-01-05 with nothing logged: session A is next, on a training day.
const MONDAY = "2026-01-05";
const FIRST = planRevision("rev-1", "Goblet squat", "Push-up");
const SECOND = planRevision("rev-2", "Split squat", "Inverted row");
const withPlan = (plan: unknown, ...notes: unknown[]) => ({ ...trainerFeed(...notes), activePlan: plan });
// Sent with SECOND, so a workout that shows it has had SECOND's answer.
const NOTE = trainerNote("n", "2026-01-05", "New plan from next session.");

const todayMoves = (page: Page) => todayCard(page).getByRole("listitem");

test("the trainer's active plan replaces the built-in one on Today and in Up next", async ({ page }) => {
  await mockServer(page, "signed-in", withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);

  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(["Goblet squat", "Push-up"]);
  await expect(page.getByRole("main").getByText("4 sets · 2 moves")).toBeVisible();
});

test("once loaded, the plan stays on the device: a failed feed and an unreachable server both keep it", async ({ page }) => {
  await mockServer(page, "signed-in", withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await page.route("**/api/trainer/feed", (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  const failed = feedRead(page);
  await page.reload();
  expect((await failed).status()).toBe(503);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);

  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
});

test("a new plan that arrives mid-workout waits, even through a reload, and lands on This Week", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);

  await openWorkout(page);
  await expect(page.getByRole("heading", { level: 1, name: "Goblet squat" })).toBeVisible();
  await logPrefilled(page);

  answer(withPlan(SECOND, NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  // The weight still steps by the first plan's dumbbell increment: the second plan has no such move.
  await expect(page.getByText("kg · ±2", { exact: true })).toBeVisible();

  // The workout resumes on the plan it started with, and the new plan waits again.
  await page.reload();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect(page.getByText("kg · ±2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A saved" })).toBeVisible();
  await expect(page.locator(".saved li span").first()).toHaveText("Goblet squat");

  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(todayMoves(page)).toHaveText([/^Split squat/, /^Inverted row/]);
  await expect.poll(() => savedPlanId(page)).toBe("rev-2");

  // Stored: an unreachable server still opens on it.
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await expect(todayMoves(page)).toHaveText([/^Split squat/, /^Inverted row/]);

  // The session logged on the first plan keeps its move's name in history.
  await tab(page, "History").click();
  await page.getByRole("button", { name: /Session A, 1 set$/ }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Goblet squat" })).toBeVisible();
});

test("the plan's training days, slots and minimum set This Week", async ({ page }) => {
  const base = planRevision("rev-1", "Goblet squat", "Push-up");
  await mockServer(page, "signed-in", withPlan({ ...base, trainingDays: [1, 3], slotsPerWeek: 2, plan: { ...base.plan, minSessionsPerWeek: 1 } }));
  // Tuesday 2026-01-06: a training day by default, a rest day in this plan.
  await openWeek(page, "2026-01-06");
  await expect(page.getByRole("heading", { level: 2, name: "Rest day" })).toBeVisible();
  await expect(page.getByText("Tuesday · 0 done · minimum 1")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Session [ABC], .*, preview$/ })).toHaveCount(2);
  await tab(page, "History").click();
  await expect(page.getByText("2 slots a week. 1 is a full week.")).toBeVisible();
});

test("a plan held through a workout applies when Start next session starts the next one from Finished", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await openWorkout(page);
  await logPrefilled(page);

  answer(withPlan(SECOND, NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.locator(".saved li span").first()).toHaveText("Goblet squat");

  await page.getByRole("button", { name: "Start next session" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Split squat" })).toBeVisible();
  await expect.poll(() => savedPlanId(page)).toBe("rev-2");
});

test("a resumed workout keeps the plan it started from when the device has since stored another", async ({ page }) => {
  await mockServer(page, "signed-in", withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await openWorkout(page);
  await logPrefilled(page);
  await expect(page.getByText("kg · ±2", { exact: true })).toBeVisible();

  // Another tab stores a revision that renames the move and steps it by 2.5 kg.
  const other = {
    ...FIRST,
    id: "rev-3",
    plan: { ...FIRST.plan, catalog: FIRST.plan.catalog.map((e) => ({ ...e, name: `${e.name} (other)`, equipment: "barbell" })) },
  };
  await storePlan(page, other);
  await page.reload();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(page.getByText("kg · ±2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.locator(".saved li span").first()).toHaveText("Goblet squat");

  // The feed's plan applies after the workout, as any plan that arrived during it.
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(todayMoves(page)).toHaveText([/^Goblet squat2/, /^Push-up2/]);
});

test("a plan the feed withdrew stays gone: a failed removal is retried on the next read, and an offline start never brings it back", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await failPlanDeletes(page);
  answer(trainerFeed(NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);
  expect(await savedPlanId(page)).toBe("rev-1");

  // Started offline, the copy whose removal failed is not used.
  let down = true;
  await page.route("**/api/**", (route) => (down ? route.abort("internetdisconnected") : route.fallback()));
  await page.reload();
  await expect(todayMoves(page).first()).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);

  // Online again, the next answer with no plan removes it.
  down = false;
  await page.reload();
  await expect.poll(() => savedPlanId(page)).toBeNull();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);
});

test("a withdrawn plan whose removal failed is removed by the next answer in the same session", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await failPlanDeletes(page);
  answer(trainerFeed(NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);

  await allowPlanDeletes(page);
  const again = feedRead(page);
  await context.setOffline(true);
  await context.setOffline(false);
  await again;
  await expect.poll(() => savedPlanId(page)).toBeNull();
});

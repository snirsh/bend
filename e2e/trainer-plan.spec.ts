import { expect, test, type Page } from "@playwright/test";
import { devFixturePlan } from "../src/app/dev-fixture.ts";
import { today } from "../src/app/today.ts";
import { logSet, startWorkout } from "../src/app/workout.ts";
import { nextSession } from "../src/engine/prescribe.ts";
import {
  allowPlanWrites,
  failPlanStartupReads,
  failPlanWrites,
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

  // After the workout, This Week runs on the feed's answer, which replaced what the other tab stored.
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(todayMoves(page)).toHaveText([/^Goblet squat2/, /^Push-up2/]);
  expect(await savedPlanId(page)).toBe("rev-1");
});

test("a plan the feed withdrew stays gone: a write that failed is made by the next load, and an offline start then opens without it", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await failPlanWrites(page);
  answer(trainerFeed(NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);
  expect(await savedPlanId(page)).toBe("rev-1");

  await page.reload();
  await expect.poll(() => savedPlanId(page)).toBeNull();

  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await expect(todayMoves(page).first()).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);
});

test("when the stored plan cannot be read at start, a read with no plan still removes it", async ({ page }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await failPlanStartupReads(page);
  answer(trainerFeed(NOTE));
  await page.reload();
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect.poll(() => savedPlanId(page)).toBeNull();
});

test("a withdrawn plan whose removal failed is removed by the next answer in the same session", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  await failPlanWrites(page);
  answer(trainerFeed(NOTE));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByText("New plan from next session.")).toBeVisible();
  await expect(todayMoves(page).filter({ hasText: "Goblet squat" })).toHaveCount(0);

  await allowPlanWrites(page);
  const again = feedRead(page);
  await context.setOffline(true);
  await context.setOffline(false);
  await again;
  await expect.poll(() => savedPlanId(page)).toBeNull();
});

test("a workout saved before workouts kept their plan resumes on the built-in plan, through every reload", async ({ page }) => {
  // The trainer's plan steps the fixture's squat by 2 kg. The built-in fixture steps it by 2.5.
  const squat = { id: "smith-squat", name: "Smith squat", equipment: "dumbbell", category: "compound", repRange: { min: 5, max: 10 }, sets: 3 };
  const trainer = { ...FIRST, plan: { ...FIRST.plan, catalog: [...FIRST.plan.catalog, squat] } };
  await mockServer(page, "signed-in", withPlan(trainer));
  await openWeek(page, MONDAY);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  // Squat and row logged, so the next set is the squat's, at 40 kg. Saved as main's build saved it, with no plan.
  const set = { weight: 40, reps: 8, rir: 2 };
  const started = logSet(logSet(startWorkout(nextSession([], devFixturePlan, today(new Date(`${MONDAY}T12:00:00`))), devFixturePlan), set), set);
  const old: Record<string, unknown> = { ...started };
  delete old.plan;
  await page.evaluate(
    (saved) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(saved, "inProgress");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    old,
  );
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect(page.locator('.pill[data-state="done"]')).toHaveCount(2);
    await expect(page.getByText("kg · ±2.5", { exact: true })).toBeVisible();
  }
});

test("a plan the trainer activates while the app sits open in the background shows when it is shown again", async ({ page }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, withPlan(FIRST));
  await openWeek(page, MONDAY);
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);

  answer(withPlan(SECOND));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(todayMoves(page)).toHaveText([/^Split squat/, /^Inverted row/]);
});

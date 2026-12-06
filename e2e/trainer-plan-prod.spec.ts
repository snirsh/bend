import { expect, test, type Page } from "@playwright/test";
import { feedRead, mockServer, openWeek, planRevision, savedPlanId, swappableFeed, tab, todayCard, trainerFeed } from "./helpers.ts";

// A production build: with no trainer plan, the built-in plan's days are empty.
const MONDAY = "2026-01-05";
const PLAN = planRevision("rev-1", "Goblet squat", "Push-up");
const EMPTY = "No exercises planned for session A yet.";

const todayMoves = (page: Page) => todayCard(page).getByRole("listitem");

test("with no plan and none stored the empty state stays; a plan replaces it, and a plan the trainer clears brings it back", async ({ page }) => {
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, trainerFeed());
  const first = feedRead(page);
  await openWeek(page, MONDAY);
  await first;
  await expect(todayCard(page).getByText(EMPTY)).toBeVisible();
  await tab(page, "Up next").click();
  await expect(page.getByRole("main").getByText(EMPTY)).toBeVisible();

  answer({ ...trainerFeed(), activePlan: PLAN });
  await page.goto("/");
  await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
  await expect.poll(() => savedPlanId(page)).toBe("rev-1");

  answer(trainerFeed());
  const cleared = feedRead(page);
  await page.reload();
  await cleared;
  await expect(todayCard(page).getByText(EMPTY)).toBeVisible();
  await expect.poll(() => savedPlanId(page)).toBeNull();

  // Cleared on the device too: an unreachable server opens on the empty state.
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await expect(todayCard(page).getByText(EMPTY)).toBeVisible();
});

test.describe("offline", () => {
  test.use({ serviceWorkers: "allow" });

  test("after one load with the trainer's plan, an offline reload opens on it", async ({ page, context }) => {
    await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: PLAN });
    await openWeek(page, MONDAY);
    await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
    await expect.poll(() => savedPlanId(page)).toBe("rev-1");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
      }
    });

    await context.setOffline(true);
    await page.reload();
    await expect(todayMoves(page)).toHaveText([/^Goblet squat/, /^Push-up/]);
    await tab(page, "Up next").click();
    await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(["Goblet squat", "Push-up"]);
  });
});

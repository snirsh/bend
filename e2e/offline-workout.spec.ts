import { expect, test } from "@playwright/test";
import { logPrefilled, openWorkout, savedHistory } from "./helpers.ts";

/**
 * Workout logging has to run against vite dev: the production preview has no split
 * and no fixture, so Start workout is hidden. The service worker also only
 * registers in production builds, so this test goes offline after the workout
 * screen is already open, then logs, finishes, and reads the saved history.
 */
test("after one online load, a workout logs and saves offline", async ({ page, context }) => {
  await page.goto("/");
  await openWorkout(page);
  await expect(page.getByRole("heading", { name: "Squat · set 1 of 3" })).toBeVisible();

  await context.setOffline(true);
  await logPrefilled(page);
  await logPrefilled(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: "Tap again to save 2 sets and finish" }).click();
  await expect(page.getByRole("heading", { name: "Session A saved" })).toBeVisible();

  const history = await savedHistory(page);
  expect(history).toHaveLength(1);
  expect(history[0]!.letter).toBe("A");
  expect(history[0]!.exercises.map((e) => [e.exerciseId, e.sets.length])).toEqual([
    ["smith-squat", 1],
    ["chest-supported-row", 1],
  ]);
});

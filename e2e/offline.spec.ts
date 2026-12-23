import { expect, test } from "@playwright/test";
import { MOVE_VISUAL_IDS } from "../src/moves/visuals.ts";
import {
  expectMovePhoto,
  GYM_DAY,
  gymPlan,
  logPrefilled,
  mockServer,
  openWorkout,
  planRevision,
  savedHistory,
  savedPlanId,
  savedWorkout,
  trainerFeed,
} from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

test("after one online load, This Week reloads and stays usable offline", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
    }
  });
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
  const cached = await page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    return paths;
  });
  const chunk = (name: string) => cached.some((p) => new RegExp(`^/assets/${name}-[\\w-]+\\.js$`).test(p));
  expect(chunk("WorkoutSheet"), "the workout's more sheet cached").toBe(true);
  expect(cached.filter((path) => path.startsWith("/moves/")).sort()).toEqual(MOVE_VISUAL_IDS.map((id) => `/moves/${id}.webp`).sort());
  expect(cached.some((p) => p.endsWith(".woff2"))).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Geist"))).toBe(true);
});

test("offline after one online load, the workout's more sheet opens from the cache, and a skip survives a reload", async ({ page, context }) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
    }
  });
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openWorkout(page);
  await logPrefilled(page);

  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: "More for Push-up" }).click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  const pushUp = page.locator(".day > li").filter({ hasText: "Push-up" });
  await expect(pushUp).toHaveAttribute("data-state", "skipped");
  await expect.poll(async () => (await savedWorkout(page))?.dropped).toHaveLength(1);
  await page.reload();
  await expect(pushUp).toHaveAttribute("data-state", "skipped");
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
});

test("a cached navigation and reload keep the History query", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
  });
  await context.setOffline(true);
  await page.goto("/?tab=history&from=coach");
  await expect(page.locator("h1")).toHaveText("Progress");
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Progress");
  await expect(page).toHaveURL(/\?tab=history&from=coach$/);
});

test("a full offline workout loads every move photo and saves every set", async ({ page, context }) => {
  const activePlan = planRevision("rev-photos", ...MOVE_VISUAL_IDS.map((id) => id.replaceAll("-", " ")));
  for (const move of activePlan.plan.catalog) move.sets = 1;
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Start workout/ })).toBeVisible();
  await expect.poll(() => savedPlanId(page)).toBe(activePlan.id);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await context.setOffline(true);
  await page.reload();
  await openWorkout(page);
  for (const id of MOVE_VISUAL_IDS) {
    const photo = page.getByRole("button", { name: /Cues & Form/ });
    await expectMovePhoto(photo.getByRole("img"), id);
    await photo.click();
    const dialog = page.getByRole("dialog", { name: /Cues & Form/ });
    await expectMovePhoto(dialog.getByRole("img"), id);
    const guidance = dialog.locator(".cue-text p");
    await expect(guidance).toHaveCount(2);
    await expect(guidance.first()).not.toBeEmpty();
    await expect(guidance.last()).not.toBeEmpty();
    await dialog.getByRole("button", { name: "Close" }).click();
    await logPrefilled(page);
  }
  await page.getByRole("button", { name: "Finish session" }).click();
  await expect(page.getByRole("heading", { name: /saved/ })).toBeVisible();
  await page.reload();
  const history = await savedHistory(page);
  expect(history).toHaveLength(1);
  expect(history[0]?.exercises.map((e) => e.exerciseId)).toEqual([...MOVE_VISUAL_IDS]);
});

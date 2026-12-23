import { catalog } from "../src/plan/plan.ts";
import { expect, test } from "@playwright/test";
import { GYM_DAY, gymPlan, logPrefilled, mockServer, moveFiles, openWorkout, resumeOn, savedWorkout, trainerFeed } from "./helpers.ts";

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
  expect(chunk("figurine3d"), "loop code cached").toBe(true);
  expect(chunk("WorkoutSheet"), "the workout's more sheet cached").toBe(true);
  for (const { id } of moveFiles) {
    expect(chunk(id), `${id} chunk cached`).toBe(true);
  }
  for (const { id } of catalog) {
    expect(cached).toEqual(expect.arrayContaining([`/moves/${id}-dark.webp`, `/moves/${id}-light.webp`]));
  }

  expect(cached.some((p) => p.endsWith(".woff2"))).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Geist"))).toBe(true);
  await resumeOn(page, "smith-squat", "Smith squat");
  await expect(page.locator(".loop canvas")).toBeVisible();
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

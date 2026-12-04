import { expect, test, type Page } from "@playwright/test";
import { importBackup, logPrefilled, mockupHistory, openWorkout } from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

const controlled = (page: Page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
    }
  });

test("the service worker never answers /api requests", async ({ page, context }) => {
  await context.route("**/api/health", (route) => route.fulfill({ json: { db: "sentinel" } }));
  await page.goto("/");
  await controlled(page);
  const [response, body] = await Promise.all([page.waitForResponse("**/api/health"), page.evaluate(() => fetch("/api/health").then((r) => r.json()))]);
  expect(body).toEqual({ db: "sentinel" });
  expect(response.fromServiceWorker()).toBe(false);
});

test("the app runs under the production headers with no CSP violations", async ({ page }) => {
  // Collected out here, so a reload cannot drop what an earlier document reported.
  const violations: string[] = [];
  await page.exposeFunction("reportCspViolation", (violation: string) => void violations.push(violation));
  await page.addInitScript(() => {
    const page = window as unknown as { reportCspViolation: (violation: string) => void };
    document.addEventListener("securitypolicyviolation", (e) => page.reportCspViolation(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const response = await page.goto("/");
  expect(response!.headers()).toMatchObject({
    "content-security-policy": expect.stringContaining("script-src 'self';"),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  });
  await controlled(page);
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  // The first logged set brings in the lazy movement loop, its canvas and its posters.
  await logPrefilled(page);
  await expect(page.locator(".loop canvas")).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export backup" }).click();
  expect((await download).suggestedFilename()).toMatch(/^bend-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: /set \d of \d/ })).toBeVisible();
  expect(violations).toEqual([]);
});

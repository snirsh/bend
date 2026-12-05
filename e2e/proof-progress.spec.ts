// Proof artifacts for Progress: screenshots and a video of opening it and picking a lift. The INP lab proxy for the
// Progress tap is in proof-progress-inp.spec.ts, on the production build. Skipped unless PROOF=1. Writes to PROOF_OUT
// (default ~/work/bend-trainer/shots/slice6).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CHECKINS, mockServer, openProgress, openWeek, PROGRESS_DAY, PROGRESS_SESSIONS, progressBody } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice6");

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.describe.configure({ mode: "serial" });

const full = async (page: Page) => {
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
};

const screens: Record<string, (page: Page) => Promise<void>> = {
  "week-with-progress": full,
  "progress-empty": async (page) => {
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
  },
  "progress-loading": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route("**/api/progress", () => {});
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByText("Loading your trainer’s review…")).toBeVisible();
  },
  "progress-failed": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route("**/api/progress", (route) => route.fulfill({ status: 500, json: { error: "internal error" } }));
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByText(/^The review could not load\./)).toBeVisible();
  },
  "progress-full": async (page) => {
    await full(page);
    await openProgress(page);
    await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
  },
};

for (const scheme of ["dark", "light"] as const) {
  for (const [name, reach] of Object.entries(screens)) {
    test(`screenshots: ${name}, ${scheme}`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      for (const viewport of [
        { width: 320, height: 700 },
        { width: 390, height: 844 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(viewport);
        await reach(page);
        await page.locator("body").focus();
        await page.screenshot({ path: join(OUT, `${name}-${viewport.width}x${viewport.height}-${scheme}.png`), fullPage: name !== "week-with-progress" });
      }
    });
  }
}

test("video: This Week, Progress, pick a lift, back", async ({ browser, baseURL }) => {
  if (!baseURL) throw new Error("Playwright baseURL is missing");
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    serviceWorkers: "block",
    recordVideo: { dir: join(OUT, "video-raw"), size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  await full(page);
  await page.waitForTimeout(1500);
  await openProgress(page);
  await page.waitForTimeout(1500);
  await page.locator(".lift", { hasText: "Smith squat" }).click();
  await expect(page.getByText("Best 85 × 6 · Dec 27")).toBeVisible();
  await page.waitForTimeout(1500);
  await page.locator(".lift", { hasText: "Bench press" }).click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await expect(page.getByRole("button", { name: "Progress" })).toBeVisible();
  await page.waitForTimeout(1500);
  const video = page.video();
  await context.close();
  await video?.saveAs(join(OUT, "video-week-to-progress.webm"));
  await video?.delete();
});

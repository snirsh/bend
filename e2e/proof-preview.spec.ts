// Proof artifacts for the workout preview and the session history: screenshots and a video of the main flow. The INP lab
// proxy for both taps, and the empty-day preview, are in proof-preview-inp.spec.ts, on the production build. Skipped
// unless PROOF=1. Writes to PROOF_OUT (default ~/work/bend-trainer/shots/slice9).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  CHECKINS,
  HISTORY_SESSIONS,
  mockServer,
  openPreview,
  openProgress,
  openWeek,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  progressBody,
  sessionOn,
} from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice9");

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.describe.configure({ mode: "serial" });

const screens: Record<string, (page: Page) => Promise<void>> = {
  week: (page) => openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS),
  "preview-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
  },
  "preview-cues-open": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    await page.getByRole("button", { name: "Cues" }).first().click();
  },
  "preview-not-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session C, Open");
  },
  "preview-null-weight": async (page) => {
    await openWeek(page, PREVIEW_DAY);
    await openPreview(page, "Session A, Next");
  },
  "preview-rest-day-anyway": async (page) => {
    await openWeek(page, "2026-01-09", PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Missed");
  },
  "preview-deload": async (page) => {
    await openWeek(page, "2026-01-14", [sessionOn("2026-01-05", "A")]);
    await openPreview(page, "Session B, Next");
  },
  "progress-with-sessions": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
  },
  "progress-sessions-empty": async (page) => {
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
  },
  "session-detail": async (page) => {
    await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Jan 5, Session A, 8 sets" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  },
  "session-detail-rough-night": async (page) => {
    await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Jan 5, Session B, 1 set" }).click();
    await expect(page.getByText(/ · rough night$/)).toBeVisible();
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
        await page.screenshot({ path: join(OUT, `${name}-${viewport.width}x${viewport.height}-${scheme}.png`), fullPage: true });
      }
    });
  }
}

test("video: This Week, a slot's preview, back, Progress, Sessions, a session, back", async ({ browser, baseURL }) => {
  if (!baseURL) throw new Error("Playwright baseURL is missing");
  mkdirSync(OUT, { recursive: true });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    serviceWorkers: "block",
    recordVideo: { dir: join(OUT, "video-raw"), size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
  await page.waitForTimeout(1500);
  await openPreview(page, "Session C, Next");
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Cues" }).first().click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await page.waitForTimeout(1000);
  await openPreview(page, "Session A, Done · Mon 5");
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await page.waitForTimeout(1000);
  await openProgress(page);
  await page.getByRole("heading", { name: "Sessions", exact: true }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Jan 5, Session A, 8 sets" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await expect(page.getByRole("button", { name: "Jan 5, Session A, 8 sets" })).toBeFocused();
  await page.waitForTimeout(1500);
  const video = page.video();
  await context.close();
  await video?.saveAs(join(OUT, "video-preview-and-history.webm"));
  await video?.delete();
});

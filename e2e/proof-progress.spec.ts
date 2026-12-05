// Proof artifacts for Progress: screenshots, a video of opening it and picking a lift, and the INP lab proxy for the
// Progress tap. Skipped unless PROOF=1. Writes to PROOF_OUT (default ~/work/bend-trainer/shots/slice6).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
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

test("video: This Week, Progress, pick a lift, back", async ({ browser }) => {
  const context = await browser.newContext({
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

test("INP lab proxy: Progress taps at 4x CPU slowdown", async ({ page }) => {
  await full(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  type Entry = { name: string; duration: number; id: number };
  // Without event timing, every tap would read as an under-threshold 0, so a missing API fails here instead.
  expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("event"))).toBe(true);
  await page.evaluate(() => {
    const w = window as unknown as { __events: Entry[] };
    w.__events = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEventTiming & { interactionId: number })[]) {
        if (e.interactionId) w.__events.push({ name: e.name, duration: e.duration, id: e.interactionId });
      }
    }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  });
  // The tapped button unmounts, so an entry's target is null: each tap's entries are told apart by clearing the list before it.
  const taps: Entry[][] = [];
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => ((window as unknown as { __events: Entry[] }).__events = []));
    await openProgress(page);
    await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
    await page.waitForTimeout(500);
    taps.push(await page.evaluate(() => (window as unknown as { __events: Entry[] }).__events));
    await page.getByRole("button", { name: "This week", exact: true }).click();
    await expect(page.getByRole("button", { name: "Progress" })).toBeVisible();
    await page.waitForTimeout(300);
  }
  // No entry means the tap finished under the 16 ms reporting threshold.
  const durations = taps.map((entries) => Math.max(0, ...entries.map((e) => e.duration)));
  const report = { cpuSlowdown: 4, taps: durations.length, worstMs: Math.max(...durations), durationsMs: durations, entries: taps };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "inp-progress-open.json"), JSON.stringify(report, null, 2));
  console.log(`INP lab proxy, Progress: ${durations.length} taps, ${durations.join(", ")} ms, worst ${report.worstMs} ms`);
  expect(report.worstMs).toBeLessThanOrEqual(200);
});

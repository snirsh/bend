// The INP lab proxy for the Progress tap, on the production build as docs/perf-budget.md requires, so it runs only in the
// preview project. History comes in through the menu's Import and /api is mocked. Skipped unless PROOF=1. Writes
// inp-progress-open.json to PROOF_OUT (default ~/work/bend-trainer/shots/slice6).
import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHECKINS, mockServer, openProgress, openWeek, PROGRESS_DAY, PROGRESS_SESSIONS, progressBody } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice6");

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

test("INP lab proxy: Progress taps at 4x CPU slowdown", async ({ page }) => {
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  // The dev server injects its client; the production build has none.
  expect(await page.locator('script[src*="@vite/client"]').count()).toBe(0);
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

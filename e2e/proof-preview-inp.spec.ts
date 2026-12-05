// The INP lab proxy for the slot tap that opens a preview and the row tap that opens a session, on the production build as
// docs/perf-budget.md requires, so it runs only in the preview project. The real plan days are still empty there, so a
// preview shows the empty-day state, which this spec also captures as screenshots. History comes in through the menu's
// Import. Skipped unless PROOF=1. Writes inp-preview-and-session.json to PROOF_OUT (default ~/work/bend-trainer/shots/slice9).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openProgress, openWeek, PROGRESS_DAY, PROGRESS_SESSIONS } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice9");
const TAPS = 5;

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

/** `processing` is the handlers' time; the rest of `duration` is input delay and the wait for the next paint. */
type Entry = { name: string; duration: number; processing: number; id: number };

const observe = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __events: Entry[] };
    w.__events = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEventTiming & { interactionId: number })[]) {
        if (e.interactionId) w.__events.push({ name: e.name, duration: e.duration, processing: e.processingEnd - e.processingStart, id: e.interactionId });
      }
    }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  });

/** Runs `tap` TAPS times, `undo` after each, and returns each tap's event entries. The list is cleared before each tap, as the tapped control unmounts. */
const measure = async (page: Page, tap: () => Promise<void>, undo: () => Promise<void>): Promise<Entry[][]> => {
  const taps: Entry[][] = [];
  for (let i = 0; i < TAPS; i++) {
    await page.evaluate(() => ((window as unknown as { __events: Entry[] }).__events = []));
    await tap();
    await page.waitForTimeout(500);
    taps.push(await page.evaluate(() => (window as unknown as { __events: Entry[] }).__events));
    await undo();
    await page.waitForTimeout(300);
  }
  return taps;
};

/**
 * Each tap's worst duration. Entries arrive after the paint, so the interaction before a tap can land in its list: only the
 * latest interaction counts. No entry means the tap finished under the 16 ms reporting threshold.
 */
const worst = (taps: Entry[][]) =>
  taps.map((entries) => {
    const latest = Math.max(0, ...entries.map((e) => e.id));
    return Math.max(0, ...entries.filter((e) => e.id === latest).map((e) => e.duration));
  });

test("INP lab proxy: slot taps to a preview and row taps to a session at 4x CPU slowdown", async ({ page }) => {
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  // The dev server injects its client; the production build has none.
  expect(await page.locator('script[src*="@vite/client"]').count()).toBe(0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  // Without event timing, every tap would read as an under-threshold 0, so a missing API fails here instead.
  expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("event"))).toBe(true);
  await observe(page);
  const slot = page.getByRole("button", { name: /^Session A, .*, preview$/ });
  const back = page.getByRole("button", { name: "This week", exact: true });
  const preview = await measure(
    page,
    async () => {
      await slot.click();
      await expect(page.getByText("No exercises planned for session A yet.")).toBeVisible();
    },
    async () => {
      await back.click();
      await expect(slot).toBeFocused();
    },
  );
  await openProgress(page);
  const row = page.getByRole("button", { name: "Jan 5, Session B, 4 sets" });
  const session = await measure(
    page,
    async () => {
      await row.click();
      await expect(page.getByRole("table")).toHaveCount(2);
    },
    async () => {
      await page.getByRole("button", { name: "Progress", exact: true }).click();
      await expect(row).toBeFocused();
    },
  );
  const report = {
    cpuSlowdown: 4,
    viewport: page.viewportSize(),
    slotToPreview: { taps: TAPS, worstMs: Math.max(...worst(preview)), durationsMs: worst(preview), entries: preview },
    rowToSession: { taps: TAPS, worstMs: Math.max(...worst(session)), durationsMs: worst(session), entries: session },
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "inp-preview-and-session.json"), JSON.stringify(report, null, 2));
  console.log(`INP lab proxy, slot to preview: ${worst(preview).join(", ")} ms, worst ${report.slotToPreview.worstMs} ms`);
  console.log(`INP lab proxy, row to session: ${worst(session).join(", ")} ms, worst ${report.rowToSession.worstMs} ms`);
  expect(report.slotToPreview.worstMs).toBeLessThanOrEqual(200);
  expect(report.rowToSession.worstMs).toBeLessThanOrEqual(200);
});

for (const scheme of ["dark", "light"] as const) {
  test(`screenshots: preview-empty-day, production build, ${scheme}`, async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    for (const viewport of [
      { width: 320, height: 700 },
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await openWeek(page, PROGRESS_DAY);
      await page.getByRole("button", { name: /^Session A, .*, preview$/ }).click();
      await expect(page.getByText("No exercises planned for session A yet.")).toBeVisible();
      await page.locator("body").focus();
      await page.screenshot({ path: join(OUT, `preview-empty-day-${viewport.width}x${viewport.height}-${scheme}.png`), fullPage: true });
    }
  });
}

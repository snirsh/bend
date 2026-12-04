// Proof artifacts for This Week and sign-in: screenshots, a before/after composite, a video of opening a workout,
// and the INP lab proxy for the Start workout tap. Skipped unless PROOF=1. Writes to PROOF_OUT (default ~/work/bend-trainer/shots/slice3).
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mockServer, openWeek, sessionOn } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice3");

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.describe.configure({ mode: "serial" });

const screens: Record<string, (page: Page) => Promise<void>> = {
  "week-midweek-nudge": async (page) => {
    await openWeek(page, "2026-01-07", [sessionOn("2026-01-01", "A")]);
    await expect(page.getByRole("status").filter({ hasText: "Every training day left" })).toBeVisible();
  },
  "week-2done-friday": async (page) => {
    await openWeek(page, "2026-01-09", [sessionOn("2026-01-04", "A"), sessionOn("2026-01-06", "B")]);
    await expect(page.locator('.slot[data-state="optional"]')).toBeVisible();
  },
  "week-friday-rest": async (page) => {
    await openWeek(page, "2026-01-09", [sessionOn("2026-01-05", "A")]);
    await expect(page.locator('.slot[data-state="missed"]')).toBeVisible();
  },
  "sign-in": async (page) => {
    await mockServer(page, "signed-out");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  },
  setup: async (page) => {
    await mockServer(page, "unregistered");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Set up your passkey" })).toBeVisible();
  },
};

for (const scheme of ["dark", "light"] as const) {
  for (const [name, reach] of Object.entries(screens)) {
    test(`screenshots: ${name}, ${scheme}`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(viewport);
        await reach(page);
        await page.locator("body").focus();
        await page.screenshot({ path: join(OUT, `after-${name}-${viewport.width}x${viewport.height}-${scheme}.png`) });
      }
    });
  }
}

test("before/after composite at 390x844, dark", async ({ page }) => {
  const before = join(OUT, "before-home-390x844-dark.png");
  const after = join(OUT, "after-week-midweek-nudge-390x844-dark.png");
  test.skip(!existsSync(before) || !existsSync(after), "needs the before shot and the after screenshots");
  const b64 = (p: string) => `data:image/png;base64,${readFileSync(p).toString("base64")}`;
  await page.setViewportSize({ width: 390 * 2 + 48, height: 844 + 40 });
  await page.setContent(`<body style="margin:0;background:#888;font:600 13px system-ui;color:#000;display:flex;gap:16px;padding:8px 16px">
    <figure style="margin:0"><figcaption>before: home was the workout</figcaption><img src="${b64(before)}" width="390" height="844"></figure>
    <figure style="margin:0"><figcaption>after: home is This Week</figcaption><img src="${b64(after)}" width="390" height="844"></figure></body>`);
  await page.screenshot({ path: join(OUT, "compare-home-390x844-dark.png") });
});

test("video: open the app, This Week, Start workout, the workout", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    recordVideo: { dir: join(OUT, "video-raw"), size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  await openWeek(page, "2026-01-07", [sessionOn("2026-01-05", "A")]);
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: /^Start workout/ }).click();
  await expect(page.getByText(/^session B · /)).toBeVisible();
  await page.waitForTimeout(3000);
  const video = page.video();
  await context.close();
  await video?.saveAs(join(OUT, "video-week-to-workout.webm"));
  await video?.delete();
});

test("INP lab proxy: Start workout taps at 4x CPU slowdown", async ({ page }) => {
  await openWeek(page, "2026-01-07", [sessionOn("2026-01-05", "A")]);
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
    await page.getByRole("button", { name: /^Start workout/ }).click();
    await expect(page.getByText(/^session B · /)).toBeVisible();
    await page.waitForTimeout(500);
    taps.push(await page.evaluate(() => (window as unknown as { __events: Entry[] }).__events));
    await page.getByRole("button", { name: "This week", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Start workout/ })).toBeVisible();
    await page.waitForTimeout(300);
  }
  // No entry means the tap finished under the 16 ms reporting threshold.
  const durations = taps.map((entries) => Math.max(0, ...entries.map((e) => e.duration)));
  const report = { cpuSlowdown: 4, taps: durations.length, worstMs: Math.max(...durations), durationsMs: durations, entries: taps };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "inp-start-workout.json"), JSON.stringify(report, null, 2));
  console.log(`INP lab proxy, Start workout: ${durations.length} taps, ${durations.join(", ")} ms, worst ${report.worstMs} ms`);
  expect(report.worstMs).toBeLessThanOrEqual(200);
});

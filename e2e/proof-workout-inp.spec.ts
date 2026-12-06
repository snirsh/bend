// The INP lab proxy for the Log set tap, on the production build as docs/perf-budget.md requires, so it runs only in the
// preview project. The trainer's plan and the history come from the mocked /api. Skipped unless PROOF=1. Writes
// inp-log-set.json to PROOF_OUT (default ~/work/bend-trainer/shots/fast-workout), named with PROOF_PREFIX ("before-").
import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logSetButton, mockServer, openWorkout, planRevision, savedHistory, trainerFeed } from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/fast-workout");
const PREFIX = process.env.PROOF_PREFIX ?? "";
const TAPS = 5;

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

// A phone's strict-durability flush takes far longer than a desktop disk's, so the second run makes each workout write report
// its commit 150 ms late: a screen that waits for the commit shows each set that much later.
for (const commitMs of [0, 150]) {
  test(`INP lab proxy: Log set taps at 4x CPU slowdown, commits ${commitMs} ms late`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
    const plan = planRevision("rev-1", "Goblet squat", "Push-up", "Dumbbell row");
    await mockServer(page, "signed-in", {
      ...trainerFeed(),
      activePlan: { ...plan, plan: { ...plan.plan, catalog: plan.plan.catalog.map((e) => ({ ...e, sets: 3 })) } },
    });
    await serverSessions(page, [syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 9, 2], ["push-up", 10, 10, 2], ["dumbbell-row", 20, 10, 2])]);
    await page.goto("/");
    expect(await page.locator('script[src*="@vite/client"]').count()).toBe(0);
    await expect(page.getByText("Goblet squat").first()).toBeVisible();
    await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
    await openWorkout(page);
    await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("24");
    // Only the workout's own writes are slowed: the history read before it lands as usual.
    if (commitMs > 0) {
      await page.evaluate((late) => {
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>) {
          const tx = transaction.apply(this, args);
          if (args[1] !== "readwrite" || ![args[0]].flat().includes("state")) return tx;
          let heard: ((this: IDBTransaction, e: Event) => unknown) | null = null;
          Object.defineProperty(tx, "oncomplete", {
            configurable: true,
            get: () => heard,
            set: (h) => {
              heard = h;
            },
          });
          tx.addEventListener("complete", (e) => setTimeout(() => heard?.call(tx, e), late));
          return tx;
        } as IDBDatabase["transaction"];
      }, commitMs);
    }

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    type Entry = { name: string; duration: number; id: number };
    expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("event"))).toBe(true);
    await page.evaluate(() => {
      const w = window as unknown as { __events: Entry[]; __tap: number; __shown: number[] };
      w.__events = [];
      w.__shown = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEventTiming & { interactionId: number })[]) {
          if (e.interactionId) w.__events.push({ name: e.name, duration: e.duration, id: e.interactionId });
        }
      }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
      // Tap to shown: from the press to the first frame that paints one more set done.
      addEventListener("pointerdown", (e) => (w.__tap = e.timeStamp), true);
      const done = () => document.querySelectorAll('.pill[data-state="done"]').length;
      let count = done();
      new MutationObserver(() => {
        if (done() === count) return;
        count = done();
        requestAnimationFrame(() => setTimeout(() => w.__shown.push(performance.now() - w.__tap)));
      }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    });

    const taps: Entry[][] = [];
    for (let i = 0; i < TAPS; i++) {
      await page.evaluate(() => ((window as unknown as { __events: Entry[] }).__events = []));
      await logSetButton(page).click();
      await expect(page.locator('.pill[data-state="done"]')).toHaveCount(i + 1);
      await page.waitForTimeout(500);
      taps.push(await page.evaluate(() => (window as unknown as { __events: Entry[] }).__events));
    }
    const shown = await page.evaluate(() => (window as unknown as { __shown: number[] }).__shown.map(Math.round));
    // No entry means the tap finished under the 16 ms reporting threshold.
    const durations = taps.map((entries) => Math.max(0, ...entries.map((e) => e.duration)));
    const report = {
      cpuSlowdown: 4,
      taps: durations.length,
      worstMs: Math.max(...durations),
      durationsMs: durations,
      tapToShownMs: shown,
      worstTapToShownMs: Math.max(...shown),
      entries: taps,
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${PREFIX}inp-log-set${commitMs ? `-commit${commitMs}` : ""}.json`), JSON.stringify(report, null, 2));
    console.log(`INP lab proxy, Log set, commit +${commitMs} ms: ${durations.join(", ")} ms, worst ${report.worstMs} ms; tap to shown ${shown.join(", ")} ms`);
    expect(report.worstMs).toBeLessThanOrEqual(200);
  });
}

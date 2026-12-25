import { expect, test, type Locator, type Page } from "@playwright/test";
import { importBackup, logPrefilled, logSetButton, mockupHistory, openWorkout } from "./helpers.ts";

const workoutWith = async (page: Page, sets: number) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  for (let i = 0; i < sets; i++) await logPrefilled(page);
};

const steppers = (page: Page) => page.getByRole("button", { name: /^(Decrease|Increase) (weight|reps)$/ });
const timerButtons = (page: Page) => page.locator("[data-timer]").getByRole("button");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

const states: Record<string, { reach: (page: Page) => Promise<void>; controls: (page: Page) => Locator[] }> = {
  "the first set, timers ready": {
    reach: (page) => workoutWith(page, 0),
    controls: (page) => [steppers(page), page.getByRole("radio"), logSetButton(page), timerButtons(page)],
  },
  "resting after 3 sets": {
    reach: async (page) => {
      await workoutWith(page, 3);
      await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "run");
    },
    controls: (page) => [steppers(page), page.getByRole("radio"), logSetButton(page), timerButtons(page)],
  },
  "all sets logged": {
    reach: (page) => workoutWith(page, 9),
    controls: (page) => [button(page, "Finish session"), timerButtons(page)],
  },
  "finished, scrolled to the cooldown": {
    reach: async (page) => {
      await workoutWith(page, 9);
      await button(page, "Finish session").click();
      await expect(page.locator('[data-timer="cooldown"]')).toHaveAttribute("data-state", "run");
      await page.locator('[data-timer="cooldown"]').scrollIntoViewIfNeeded();
    },
    controls: (page) => [button(page, "Start next session"), button(page, "Back to this week"), timerButtons(page)],
  },
};

for (const [state, { reach, controls }] of Object.entries(states)) {
  test(`at 320 px, ${state}: nothing scrolls sideways and every control is at least 44 × 44`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await reach(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    for (const control of [...controls(page), page.getByRole("main").getByRole("link", { name: /^(Gym mode|Sync to Apple Health)/ })]) {
      const boxes = await control.evaluateAll((els) =>
        els.map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent ?? "", ...el.getBoundingClientRect().toJSON() })),
      );
      expect(boxes.length, String(control)).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.width, `${box.name} width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${box.name} height`).toBeGreaterThanOrEqual(44);
      }
    }
  });
}

test("when the fonts arrive after the first paint, no box on the logging screen and no number in a field or timer moves", async ({ page }) => {
  await workoutWith(page, 1);
  // Routed requests skip the cache, so the fonts arrive late and swap in over the fallback faces.
  await page.route(/\/fonts\/.*\.woff2$/, async (route) => {
    await new Promise((done) => setTimeout(done, 1500));
    await route.continue();
  });
  // A number in a field is hidden from the page, so only a layout shift with no node reports it moving.
  await page.addInitScript(() => {
    const w = window as unknown as { hidden: number };
    w.hidden = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { sources: { node?: Node | null }[] })[]) w.hidden += entry.sources.filter((s) => !s.node).length;
    }).observe({ type: "layout-shift", buffered: true });
  });
  // Chromium reports only shifts of 3 px or more, so the boxes are compared exactly.
  const boxes = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".title, .move-row, .set-card, .now-title, .big-field, .big-num, .rir-seg, .set-card .btn, .day, .switch-row, .timer, .time")].map(
        (e) => {
          const r = e.getBoundingClientRect();
          return `${e.className} ${r.x},${r.y} ${r.width}×${r.height}`;
        },
      ),
    );
  // The load event waits for the preloaded fonts, so the reload returns at once and the screen is read before they land.
  await page.reload({ waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 2, name: "Row · set 1 of 3" })).toBeVisible();
  const before = await boxes();
  expect(await page.evaluate(() => document.fonts.check("16px 'Geist Mono'")), "the fonts are still on their way").toBe(false);
  await page.waitForFunction(() => document.fonts.check("16px Geist") && document.fonts.check("16px 'Geist Mono'"));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await boxes()).toEqual(before);
  expect(await page.evaluate(() => (window as unknown as { hidden: number }).hidden), "shifts of a number inside a field").toBe(0);
});

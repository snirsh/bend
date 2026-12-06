// Proof screenshots for the workout, the rest timer, the cooldown and the finished screen, on the dev fixture with a
// synthetic history. Skipped unless PROOF=1. Writes to PROOF_OUT (default ~/work/bend-trainer/shots/lime-b), each file
// prefixed with PROOF_PREFIX (for example "before-").
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { importBackup, logPrefilled, mockupHistory, openWorkout } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/lime-b");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

const startedAt = (page: Page, timer: "rest" | "cooldown") =>
  page.evaluate((t) => JSON.parse(localStorage.getItem("bend.timers.v1") ?? "{}")[t].startedAt as number, timer);

const begin = async (page: Page) => {
  await page.clock.install();
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
};

const finish = async (page: Page) => {
  await begin(page);
  for (let i = 0; i < 9; i++) await logPrefilled(page);
  await page.getByRole("button", { name: "Finish session" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /saved$/ })).toBeVisible();
  await page.clock.pauseAt((await startedAt(page, "cooldown")) + 75_000);
  await expect(page.locator('[data-timer="cooldown"] .time')).toHaveText("3:45");
};

const screens: Record<string, (page: Page) => Promise<void>> = {
  workout: async (page) => {
    await begin(page);
    await expect(page.getByRole("button", { name: "Log set" })).toBeEnabled();
  },
  rest: async (page) => {
    await begin(page);
    for (let i = 0; i < 3; i++) await logPrefilled(page);
    await page.clock.pauseAt((await startedAt(page, "rest")) + 32_000);
    await expect(page.locator('[data-timer="rest"] .time')).toHaveText("1:28");
  },
  "all-logged": async (page) => {
    await begin(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await expect(page.getByRole("heading", { name: "All sets logged" })).toBeVisible();
  },
  finished: finish,
  cooldown: async (page) => {
    await finish(page);
    await page.locator('[data-timer="cooldown"]').scrollIntoViewIfNeeded();
  },
};

for (const scheme of ["dark", "light"] as const) {
  for (const [name, reach] of Object.entries(screens)) {
    for (const width of [390, 1280, 320]) {
      test(`screenshot: ${name}, ${width}, ${scheme}`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
        await reach(page);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.screenshot({ path: join(OUT, `${PREFIX}${name}-${width}-${scheme}.png`) });
        if (width === 390) await page.screenshot({ path: join(OUT, `${PREFIX}${name}-${width}-${scheme}-full.png`), fullPage: true });
      });
    }
  }
}

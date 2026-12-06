// Proof screenshots for gym-proofing the workout in progress: mid-session, each sheet open, and a skipped move in the day
// list, at 390 and 1280 in dark and light. Skipped unless PROOF=1. Writes to PROOF_OUT (default
// ~/work/bend-trainer/shots/gym-proofing), each file prefixed with PROOF_PREFIX (for example "before-").
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { GYM_DAY, gymPlan, logPrefilled, mockServer, openWorkout, savedHistory, trainerFeed } from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/gym-proofing");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

const begin = async (page: Page) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
  await serverSessions(page, [
    syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 12, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2], ["split-squat", 16, 10, 2]),
  ]);
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  await openWorkout(page);
  await logPrefilled(page);
  await logPrefilled(page);
};

const more = (page: Page, move: string) => page.getByRole("button", { name: `More for ${move}` });

const screens: Record<string, (page: Page) => Promise<void>> = {
  "mid-session": async (page) => {
    await begin(page);
    await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  },
  "more-sheet": async (page) => {
    await begin(page);
    await more(page, "Goblet squat").click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  "edit-last-set": async (page) => {
    await begin(page);
    await more(page, "Goblet squat").click();
    await page.getByRole("button", { name: "Edit last set" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  reorder: async (page) => {
    await begin(page);
    await more(page, "Push-up").click();
    await page.getByRole("button", { name: "Reorder moves" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  "swap-picker": async (page) => {
    await begin(page);
    await more(page, "Dumbbell row").click();
    await page.getByRole("button", { name: "Swap for another move" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  skipped: async (page) => {
    await begin(page);
    await more(page, "Dumbbell row").click();
    await page.getByRole("button", { name: "Skip Dumbbell row" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  },
};

for (const scheme of ["dark", "light"] as const) {
  for (const [name, reach] of Object.entries(screens)) {
    for (const width of [390, 1280]) {
      test(`screenshot: ${name}, ${width}, ${scheme}`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
        await reach(page);
        await page.screenshot({ path: join(OUT, `${PREFIX}${name}-${width}-${scheme}.png`) });
      });
    }
  }
}

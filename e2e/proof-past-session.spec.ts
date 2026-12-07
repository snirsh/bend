// Proof screenshots for adding a past session, on synthetic history only. Skipped unless PROOF=1. Writes to PROOF_OUT
// (default ~/work/bend-trainer/shots/past-session), each file prefixed with PROOF_PREFIX (for example "before-").
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { addPastSet, GYM_DAY, gymPlan, mockServer, openPastSession, openProgress, reviewPastSession, swappableFeed, trainerFeed } from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/past-session");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

const MONDAY_A = syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 7, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2]);

const progress = async (page: Page) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in");
  await swappableFeed(page, { ...trainerFeed(), activePlan: gymPlan() });
  await serverSessions(page, [MONDAY_A]);
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openProgress(page);
  await expect(page.getByRole("button", { name: /Session A, 3 sets/ })).toBeVisible();
};

const form = async (page: Page) => {
  await progress(page);
  await openPastSession(page);
};

const screens: Record<string, (page: Page) => Promise<void>> = {
  progress,
  form,
  errors: async (page) => {
    await form(page);
    await page.getByRole("button", { name: "Add set" }).click();
    await page.getByRole("button", { name: "Review and save" }).click();
    await expect(page.getByText("Add at least one set.")).toBeVisible();
  },
  sets: async (page) => {
    await form(page);
    await page.getByLabel("Date").fill("2026-01-02");
    await addPastSet(page, "Goblet squat", 24, 6, 2);
    await addPastSet(page, "Goblet squat", 24, 6, 1);
    await addPastSet(page, "Push-up", 10, 10, 2);
  },
  "confirm-today": async (page) => {
    await form(page);
    await reviewPastSession(page, "2026-01-07", "B", ["Goblet squat", 24, 9, 2], ["Push-up", 10, 10, 2]);
  },
  "confirm-backfill": async (page) => {
    await form(page);
    await reviewPastSession(page, "2026-01-02", "C", ["Goblet squat", 24, 6, 2], ["Goblet squat", 24, 6, 1]);
  },
  duplicate: async (page) => {
    await form(page);
    await reviewPastSession(page, "2026-01-05", "A", ["Goblet squat", 24, 7, 2], ["Push-up", 10, 9, 2], ["Dumbbell row", 20, 10, 2]);
  },
  saved: async (page) => {
    await form(page);
    await reviewPastSession(page, "2026-01-06", "B", ["Dumbbell row", 20, 10, 2]);
    await page.getByRole("button", { name: "Save session" }).click();
    await expect(page.locator(".notice", { hasText: "Session added." })).toBeVisible();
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
        await page.screenshot({ path: join(OUT, `${PREFIX}${name}-${width}-${scheme}.png`), fullPage: true });
      });
    }
  }
}

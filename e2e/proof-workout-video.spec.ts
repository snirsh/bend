// A short recording of logging sets on the workout screen: each set shows done with hit or miss as it is tapped. Skipped
// unless PROOF=1. Writes log-sets.webm to PROOF_OUT (default ~/work/bend-trainer/shots/fast-workout), named with PROOF_PREFIX.
import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { logSetButton, mockServer, openWorkout, planRevision, repsInput, trainerFeed } from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/fast-workout");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.use({ video: { mode: "on", size: { width: 390, height: 844 } } });

test("video: logging a few sets, each shown at once with hit or miss", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: planRevision("rev-1", "Goblet squat", "Push-up", "Dumbbell row") });
  await serverSessions(page, [syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 12, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2])]);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect.poll(() => page.getByText("Goblet squat").count()).toBeGreaterThan(0);
  await openWorkout(page);
  await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  for (const reps of [8, 7, 10, 9]) {
    await page.waitForTimeout(700);
    await repsInput(page).fill(String(reps));
    await logSetButton(page).click();
  }
  await page.waitForTimeout(1500);
  const video = page.video();
  await page.close();
  mkdirSync(OUT, { recursive: true });
  await video?.saveAs(join(OUT, `${PREFIX}log-sets.webm`));
});

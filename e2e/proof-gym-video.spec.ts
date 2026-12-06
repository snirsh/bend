// A short recording of the workout's "more" controls: edit the last set, add a set, reorder, swap and skip. Skipped unless
// PROOF=1. Writes gym-proofing.webm to PROOF_OUT (default ~/work/bend-trainer/shots/gym-proofing), named with PROOF_PREFIX.
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { GYM_DAY, gymPlan, logPrefilled, mockServer, openWorkout, savedHistory, trainerFeed } from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/gym-proofing");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.use({ video: { mode: "on", size: { width: 390, height: 844 } } });

const more = (page: Page, move: string) => page.getByRole("button", { name: `More for ${move}` });

test("video: edit the last set, add a set, reorder, swap and skip", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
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
  const beat = () => page.waitForTimeout(700);
  await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  await beat();
  await more(page, "Goblet squat").click();
  await beat();
  await page.getByRole("button", { name: "Edit last set" }).click();
  await beat();
  await page.getByRole("dialog").getByRole("button", { name: "Increase reps" }).click();
  await beat();
  await page.getByRole("button", { name: "Save set" }).click();
  await beat();
  await more(page, "Goblet squat").click();
  await beat();
  await page.getByRole("button", { name: "Add a set" }).click();
  await beat();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  await beat();
  await page.getByRole("button", { name: "Move Push-up down" }).click();
  await beat();
  await page.getByRole("button", { name: "Done" }).click();
  await beat();
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  await beat();
  await page.getByRole("button", { name: /^Inverted row/ }).click();
  await beat();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const video = page.video();
  await page.close();
  mkdirSync(OUT, { recursive: true });
  await video?.saveAs(join(OUT, `${PREFIX}gym-proofing.webm`));
});

// Proof artifacts for slice 4: screenshots of trainer notes, RIR and the finished screen's sync line, and two videos of a
// session that syncs, online and after a stretch offline. Skipped unless PROOF=1. Writes to PROOF_OUT (default ~/work/bend-trainer/shots/slice4).
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { importBackup, logSetButton, mockServer, mockupHistory, openWeek, openWorkout, syncLine, trainerFeed, trainerNote } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/slice4");

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");
test.describe.configure({ mode: "serial" });

// Wednesday 2026-01-07 after the mockup's A on Monday: session B is next, every set prefilled from last time.
const WEDNESDAY = "2026-01-07";
const FEED = trainerFeed(
  trainerNote("b", "2026-01-06", "Squat: three seconds down, then drive.\nStop a set early if the bar path drifts.", { letter: "B" }),
  trainerNote("week", "2026-01-04", "Two sessions this week is plenty. Sleep first.", { kind: "week", letter: null, weekStart: "2026-01-04" }),
);

const open = async (page: Page) => {
  await mockServer(page, "signed-in", FEED);
  await openWeek(page, WEDNESDAY);
  await importBackup(page, mockupHistory(new Date(`${WEDNESDAY}T12:00:00`)));
};

/** Logs the current set with `rir` picked, then waits for the ticker to show it done. */
const logWithRir = async (page: Page, rir: string) => {
  const done = page.locator('.pill[data-state="done"]');
  const before = await done.count();
  await page.getByRole("radio", { name: rir, exact: true }).click();
  await logSetButton(page).click();
  await expect(done).toHaveCount(before + 1);
};

const finish = async (page: Page) => {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /saved$/ })).toBeVisible();
};

const screens: Record<string, (page: Page, context: BrowserContext) => Promise<void>> = {
  "week-with-notes": async (page) => {
    await open(page);
    await expect(page.locator(".notes li")).toHaveCount(2);
  },
  "workout-intro": async (page) => {
    await open(page);
    await openWorkout(page);
  },
  "logging-with-rir": async (page) => {
    await open(page);
    await openWorkout(page);
    await logWithRir(page, "2");
    await page.getByRole("radio", { name: "5 or more" }).click();
  },
  "finished-synced": async (page) => {
    await open(page);
    await openWorkout(page);
    await logWithRir(page, "2");
    await finish(page);
    await expect(syncLine(page)).toHaveText("Synced");
  },
  "finished-saved-on-device": async (page, context) => {
    await open(page);
    await context.setOffline(true);
    await openWorkout(page);
    await logWithRir(page, "2");
    await finish(page);
    await expect(syncLine(page)).toHaveText("Saved on this device");
  },
};

for (const scheme of ["dark", "light"] as const) {
  for (const [name, reach] of Object.entries(screens)) {
    test(`screenshots: ${name}, ${scheme}`, async ({ browser }) => {
      mkdirSync(OUT, { recursive: true });
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 800 },
      ]) {
        // A fresh context per viewport, so each starts from the same stored history.
        const context = await browser.newContext({ viewport, colorScheme: scheme, reducedMotion: "reduce" });
        const page = await context.newPage();
        await reach(page, context);
        await page.locator("body").focus();
        await page.screenshot({ path: join(OUT, `after-${name}-${viewport.width}x${viewport.height}-${scheme}.png`) });
        await context.close();
      }
    });
  }
}

const record = async (browser: Browser, name: string, run: (page: Page, context: BrowserContext) => Promise<void>) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    recordVideo: { dir: join(OUT, "video-raw"), size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  await run(page, context);
  const video = page.video();
  await context.close();
  await video?.saveAs(join(OUT, `${name}.webm`));
  await video?.delete();
};

test("video A: open, Start workout, two sets with RIR, Finish, Synced", async ({ browser }) => {
  await record(browser, "video-a-online-synced", async (page) => {
    await open(page);
    await page.waitForTimeout(1500);
    await openWorkout(page);
    await page.waitForTimeout(1000);
    await logWithRir(page, "2");
    await page.waitForTimeout(800);
    await logWithRir(page, "5 or more");
    await page.waitForTimeout(800);
    await finish(page);
    await expect(syncLine(page)).toHaveText("Synced");
    await page.waitForTimeout(2500);
  });
});

test("video B: the same session offline, Saved on this device, back online, Synced", async ({ browser }) => {
  await record(browser, "video-b-offline-then-synced", async (page, context) => {
    await open(page);
    await context.setOffline(true);
    await page.waitForTimeout(1500);
    await openWorkout(page);
    await page.waitForTimeout(1000);
    await logWithRir(page, "2");
    await page.waitForTimeout(800);
    await logWithRir(page, "5 or more");
    await page.waitForTimeout(800);
    await finish(page);
    await expect(syncLine(page)).toHaveText("Saved on this device");
    await page.waitForTimeout(2000);
    await context.setOffline(false);
    await expect(syncLine(page)).toHaveText("Synced");
    await page.waitForTimeout(2500);
  });
});

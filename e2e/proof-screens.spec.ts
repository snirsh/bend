// Proof screenshots for Progress, its Sessions list, a past session, the preview, sign-in, setup, the menu and the
// all-sets-logged workout, on synthetic history only. Skipped unless PROOF=1. Writes to PROOF_OUT (default
// ~/work/bend-trainer/shots/lime-c), each file prefixed with PROOF_PREFIX (for example "before-").
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  CHECKINS,
  HISTORY_SESSIONS,
  importBackup,
  logPrefilled,
  mockServer,
  mockupHistory,
  openPreview,
  openProgress,
  openWeek,
  openWorkout,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  progressBody,
} from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/lime-c");
const PREFIX = process.env.PROOF_PREFIX ?? "";

test.skip(!process.env.PROOF, "set PROOF=1 to capture proof artifacts");

const progress = async (page: Page) => {
  await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
  await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
  await openProgress(page);
  await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Trainer review" }).getByRole("listitem")).toHaveCount(3);
};

const screens: Record<string, (page: Page) => Promise<void>> = {
  progress,
  sessions: async (page) => {
    await progress(page);
    await page.getByRole("region", { name: "Sessions", exact: true }).evaluate((el) => el.scrollIntoView({ block: "start" }));
  },
  "session-detail": async (page) => {
    await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Jan 5, Session A, 8 sets" }).click();
    await expect(page.getByRole("table")).toHaveCount(3);
  },
  preview: async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    await expect(page.getByRole("button", { name: "Start this workout" })).toBeVisible();
  },
  "sign-in": async (page) => {
    await mockServer(page, "signed-out");
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  },
  setup: async (page) => {
    await mockServer(page, "unregistered");
    await page.route("**/api/auth/register/options", (route) => route.fulfill({ status: 403, json: { error: "wrong setup token" } }));
    await page.goto("/");
    await page.getByLabel("Setup token").fill("synthetic-setup-token-0123");
    await page.getByRole("button", { name: "Set up passkey" }).click();
    await expect(page.getByRole("alert")).toHaveText("That setup token was not accepted.");
  },
  menu: async (page) => {
    await mockServer(page, "signed-in");
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "Sign out" })).toBeVisible();
  },
  "all-logged": async (page) => {
    const noon = new Date(`${PREVIEW_DAY}T12:00:00`);
    await page.clock.setFixedTime(noon);
    await page.goto("/");
    await importBackup(page, mockupHistory(noon));
    await openWorkout(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await expect(page.getByRole("heading", { name: "All sets logged" })).toBeVisible();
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

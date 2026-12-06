// The screens a trainer plan changes, with a synthetic plan: axe at 390 and 1280 in both schemes, 44 px targets and no
// sideways scroll at 320. With PROOF=1 it also writes screenshots to PROOF_OUT (default ~/work/bend-trainer/shots/active-plan).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { finishEarly, mockServer, openWeek, openWorkout, planRevision, tab, todayCard, trainerFeed } from "./helpers.ts";

const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? ".", "work/bend-trainer/shots/active-plan");
const MONDAY = "2026-01-05";
const FEED = { ...trainerFeed(), activePlan: planRevision("rev-1", "Goblet squat", "Push-up") };

const screens: Record<string, (page: Page) => Promise<void>> = {
  today: async (page) => {
    await expect(todayCard(page).getByRole("listitem")).toHaveText([/^Goblet squat/, /^Push-up/]);
  },
  "up-next": async (page) => {
    await expect(todayCard(page).getByRole("listitem")).toHaveCount(2);
    await tab(page, "Up next").click();
    await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(["Goblet squat", "Push-up"]);
  },
  workout: async (page) => {
    await expect(todayCard(page).getByRole("listitem")).toHaveCount(2);
    await openWorkout(page);
    await expect(page.getByRole("heading", { level: 1, name: "Goblet squat" })).toBeVisible();
  },
  finished: async (page) => {
    await expect(todayCard(page).getByRole("listitem")).toHaveCount(2);
    await openWorkout(page);
    await finishEarly(page);
    await expect(page.locator(".saved li span").first()).toHaveText("Goblet squat");
  },
};

const open = async (page: Page, screen: string) => {
  await mockServer(page, "signed-in", FEED);
  await openWeek(page, MONDAY);
  await screens[screen]!(page);
};

for (const screen of Object.keys(screens)) {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    for (const colorScheme of ["dark", "light"] as const) {
      test(`axe: no violations of any impact, ${screen} with a trainer plan, ${viewport.width} ${colorScheme}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await open(page, screen);
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
        expect(results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        if (process.env.PROOF && (screen === "today" || screen === "up-next")) {
          mkdirSync(OUT, { recursive: true });
          await page.screenshot({ path: join(OUT, `${screen}-${viewport.width}-${colorScheme}.png`), fullPage: true });
        }
      });
    }
  }

  test(`at 320 the ${screen} screen with a trainer plan has no sideways scroll, and its controls are at least 44 × 44 px`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, screen);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("button, input, a[href], summary, [role=radio], [role=switch], [role=button]")]
        // A native input out of the tab order stands behind a segment or switch, which is measured as its own control.
        .filter((el) => el.offsetParent !== null && !el.matches('input[tabindex="-1"]'))
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ el, box }) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(box.width)}×${Math.round(box.height)}`),
    );
    expect(small).toEqual([]);
  });
}

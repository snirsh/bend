import { expect, test, type Page } from "@playwright/test";
import { logPrefilled, logSetButton, openWorkout, restTime, seconds, weightInput } from "./helpers.ts";

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => s === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

/**
 * Freezes the page clock, hides the page, moves the wall clock to `msAfterStart` after the
 * rest started without running any timer callbacks, then shows the page again.
 */
const hiddenUntil = async (page: Page, startedAt: number, msAfterStart: number) => {
  await page.clock.pauseAt(startedAt + 1_000);
  await setVisibility(page, "hidden");
  await page.clock.setSystemTime(startedAt + msAfterStart);
  await setVisibility(page, "visible");
};

let startedAt = 0;

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await openWorkout(page);
  await logPrefilled(page);
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "run");
  // The start time the app stored after the tap's paint, so the gap is measured from the real start.
  await expect.poll(() => storedRest(page).then((r) => r?.kind)).toBe("running");
  startedAt = (await storedRest(page))!.startedAt;
});

type StoredRest = { kind: string; startedAt: number };
const storedRest = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("bend.timers.v1") ?? "{}") as { rest?: StoredRest }).rest ?? null);

/**
 * Runs `during` in the Log set tap's own task, after the app has handled it, and keeps what the timers storage held then.
 * `hide` also hides the page in that task, as a lock right after the tap does.
 */
const tapLogSet = async (page: Page, hide: boolean) => {
  await page.evaluate((hide) => {
    const w = window as unknown as { duringTap?: string | null; tapAt?: number };
    // Log set submits its form, and the app logs on submit, so this runs after the app in the same task.
    addEventListener(
      "submit",
      () => {
        w.tapAt = Date.now();
        if (hide) {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        }
        w.duringTap = localStorage.getItem("bend.timers.v1");
      },
      { once: true },
    );
  }, hide);
  if ((await weightInput(page).inputValue()) === "") await weightInput(page).fill("40");
  if ((await page.getByRole("radio", { checked: true }).count()) === 0) await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  return page.evaluate(() => {
    const w = window as unknown as { duringTap: string | null; tapAt: number };
    return { during: (JSON.parse(w.duringTap ?? "{}") as { rest: StoredRest }).rest, tapAt: w.tapAt };
  });
};

test("the next set's rest starts at the tap, and the tap writes nothing: the start is stored after the paint", async ({ page }) => {
  await page.clock.runFor(5_000);
  const { during, tapAt } = await tapLogSet(page, false);
  expect(during.startedAt).toBe(startedAt);
  // The app queued its save during the tap, so it runs before this frame and task. The next tick, which saves too, is up
  // to a second away, so only the save after the paint can pass the checks below.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  const stored = (await storedRest(page))!;
  expect(stored.startedAt).not.toBe(startedAt);
  expect(stored.kind).toBe("running");
  expect(tapAt - stored.startedAt).toBeGreaterThanOrEqual(0);
  expect(tapAt - stored.startedAt).toBeLessThan(100);
});

test("a lock right after the tap still stores the new rest, and a reload keeps it", async ({ page }) => {
  await page.clock.runFor(5_000);
  const { during, tapAt } = await tapLogSet(page, true);
  expect(during.kind).toBe("running");
  expect(tapAt - during.startedAt).toBeGreaterThanOrEqual(0);
  expect(tapAt - during.startedAt).toBeLessThan(100);
  await page.reload();
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "run");
  expect((await storedRest(page))?.startedAt).toBe(during.startedAt);
});

test("after 90 s hidden, the rest timer shows 0:30 of 2:00", async ({ page }) => {
  await hiddenUntil(page, startedAt, 90_000);
  const shown = await restTime(page).innerText();
  console.log(`rest shown after 90 s hidden: ${shown}`);
  expect(Math.abs(seconds(shown) - 30)).toBeLessThanOrEqual(1);
});

test("a rest that ends while hidden shows done on return", async ({ page }) => {
  await hiddenUntil(page, startedAt, 150_000);
  await expect(restTime(page)).toHaveText("0:00");
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "done");
  await expect(page.locator('[data-timer="rest"]').getByText("done", { exact: true })).toBeVisible();
});

test("a paused rest keeps its remaining time through a reload", async ({ page }) => {
  // The row's movement loop has its own "Pause row loop" button once its lazy chunk loads, when the page is idle. Waiting
  // for it means every run has both on screen, so the click below always picks the rest card's Pause, however fast CI is.
  await expect(page.getByRole("button", { name: "Pause row loop" })).toBeVisible();
  await page.locator('[data-timer="rest"]').getByRole("button", { name: "Pause", exact: true }).click();
  const paused = await restTime(page).innerText();
  await page.clock.fastForward(60_000);
  await page.reload();
  await expect(restTime(page)).toHaveText(paused);
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "paused");
});

test("a wall clock jumping back does not give rest time back, and an expired rest stays done", async ({ page }) => {
  await page.clock.pauseAt(startedAt + 90_000);
  await expect(restTime(page)).toHaveText("0:30");
  await page.clock.setSystemTime(startedAt + 30_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(restTime(page)).toHaveText("0:30");

  await page.clock.setSystemTime(startedAt + 125_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "done");
  await page.clock.setSystemTime(startedAt + 10_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "done");
  // Preact runs effects on animation frames, which a paused fake clock never delivers.
  await page.clock.resume();
  await page.reload();
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "done");
  await expect(restTime(page)).toHaveText("0:00");
});

test("every other timer change is stored within its action: Pause, and Finish handing rest over to the cooldown", async ({ page }) => {
  // With no frames, a save that waits for the next paint never happens, so only a save made in the action is seen.
  await page.evaluate(() => (window.requestAnimationFrame = () => 0));
  await page.locator('[data-timer="rest"]').getByRole("button", { name: "Pause", exact: true }).click();
  expect((await storedRest(page))?.kind).toBe("paused");

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  // Read storage in the task after the saved screen appears, which follows the handoff and comes long before the
  // cooldown's first tick, which saves too.
  await page.evaluate(() => {
    const w = window as unknown as { atFinish?: string | null };
    const seen = new MutationObserver(() => {
      if (![...document.querySelectorAll("h1")].some((h) => (h.textContent ?? "").endsWith(" saved"))) return;
      seen.disconnect();
      setTimeout(() => (w.atFinish = localStorage.getItem("bend.timers.v1")));
    });
    seen.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Session [ABC] saved$/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { atFinish?: string | null }).atFinish ?? null)).not.toBeNull();
  const stored = await page.evaluate(() => JSON.parse((window as unknown as { atFinish: string }).atFinish) as Record<"rest" | "cooldown", StoredRest>);
  expect(stored.rest.kind).toBe("idle");
  expect(stored.cooldown.kind).toBe("running");
});

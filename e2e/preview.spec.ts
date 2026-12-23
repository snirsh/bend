import { expect, test, type Page } from "@playwright/test";
import { movementCues } from "../src/app/cues.ts";
import {
  dayTitle,
  expectMovePhoto,
  expectVisibleFocus,
  finishEarly,
  mockServer,
  openPreview,
  openWeek,
  planRevision,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  savedHistory,
  sessionOn,
  trainerFeed,
  trainerNote,
  weekHeading,
} from "./helpers.ts";

const SLOTS = ["Session A, Done · Mon 5", "Session B, Next", "Session C, Open"] as const;
const slot = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}, preview$`) });
const back = (page: Page) => page.getByRole("button", { name: "This week", exact: true });
const startHere = (page: Page) => page.getByRole("button", { name: /^Start this workout/ });
const exercises = (page: Page) => page.locator(".planned");

test("each slot opens its session's preview with focus on its heading, and the way back focuses that slot", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  for (const name of SLOTS) {
    const letter = name.slice("Session ".length, "Session ".length + 1);
    await slot(page, name).click();
    await expect(page.getByRole("heading", { level: 1, name: `Session ${letter}` })).toBeFocused();
    await expect(page.getByText(`session ${letter} preview`, { exact: true })).toBeVisible();
    await back(page).click();
    await expect(weekHeading(page)).toBeVisible();
    await expect(slot(page, name)).toBeFocused();
  }
});

test("A, B and C show a loaded photo button for every planned move", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  const moves = ["smith-squat", "chest-supported-row", "bench-press"];
  for (const session of SLOTS) {
    await openPreview(page, session);
    await expect(exercises(page)).toHaveCount(moves.length);
    for (const [i, id] of moves.entries()) {
      const row = exercises(page).nth(i);
      const heading = row.getByRole("heading", { level: 2 });
      const name = await heading.innerText();
      const thumb = row.getByRole("button", { name: `Cues & Form · ${name}`, exact: true });
      await expect(thumb).toHaveAttribute("aria-haspopup", "dialog");
      await expect(heading.or(thumb).first()).toHaveRole("heading");
      await expectMovePhoto(thumb.getByRole("img"), id);
      const box = await thumb.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await back(page).click();
  }
});

test("a custom move can show a related photo without cues, or an initial without a photo", async ({ page }) => {
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: planRevision("custom", "Goblet squat", "Synthetic move") });
  await openWeek(page, PREVIEW_DAY);
  await expect(page.getByText("Goblet squat", { exact: true })).toBeVisible();
  await openPreview(page, "Session A, Next");
  const fallback = exercises(page).last();
  await expect(fallback.locator(".move-thumb")).toHaveText("S");
  await expect(fallback.getByRole("button")).toHaveCount(0);
  const name = "Cues & Form · Goblet squat";
  await page.getByRole("button", { name }).click();
  const dialog = page.getByRole("dialog", { name });
  await expectMovePhoto(dialog.getByRole("img"), "smith-squat");
  await expect(dialog).toContainText("Related exercise shown: smith squat");
  await expect(dialog).toContainText("No cue for this move yet.");
});

test("every tile state opens its preview, and the way back focuses that tile: done, next and open midweek, missed and optional on Friday", async ({ page }) => {
  for (const [date, tiles] of [
    [
      PREVIEW_DAY,
      [
        ["done", "Session A, Done · Mon 5"],
        ["next", "Session B, Next"],
        ["open", "Session C, Open"],
      ],
    ],
    [
      "2026-01-09",
      [
        ["done", "Session A, Done · Mon 5"],
        ["missed", "Session B, Missed"],
        ["optional", "Session C, Optional"],
      ],
    ],
  ] as const) {
    await openWeek(page, date, PREVIEW_SESSIONS);
    for (const [state, name] of tiles) {
      await expect(page.locator(`.slot[data-state="${state}"]`).getByRole("button")).toHaveAccessibleName(`${name}, preview`);
      await slot(page, name).click();
      await expect(page.getByRole("heading", { level: 1, name: name.slice(0, "Session A".length) })).toBeFocused();
      await back(page).click();
      await expect(slot(page, name)).toBeFocused();
    }
  }
});

test("the way back from a preview focuses its slot once: after a workout started later, This Week focuses its heading", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session C, Open");
  await back(page).click();
  await expect(slot(page, "Session C, Open")).toBeFocused();
  await page.getByRole("button", { name: "Start workout · B" }).click();
  await back(page).click();
  await expect(weekHeading(page)).toBeFocused();
  await expect(slot(page, "Session C, Open")).not.toBeFocused();
});

test("the preview lists the moves the workout will prescribe today: sets × rep range, the target weight and the cues", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  await expect(page.getByText("9 sets · 3 moves", { exact: true })).toBeVisible();
  await expect(exercises(page).getByRole("heading", { level: 2 })).toHaveText(["Smith squat", "Chest supported row", "Bench press"]);
  await expect(exercises(page).locator(".last [aria-hidden]")).toHaveText(["3 × 5–10", "3 × 8–10", "3 × 8–10"]);
  await expect(exercises(page).locator(".last .sr")).toHaveText(["3 sets of 5 to 10 reps", "3 sets of 8 to 10 reps", "3 sets of 8 to 10 reps"]);
  await expect(exercises(page).locator(".target")).toHaveText(["80 kg", "60 kg", "60 kg"]);
  const squat = exercises(page).first();
  await squat.getByRole("button", { name: / cues$/ }).click();
  await expect(squat.getByRole("heading", { level: 3, name: "Common mistake" })).toBeVisible();
});

test("a lift never logged asks for a starting weight instead of a number", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY);
  await openPreview(page, "Session A, Next");
  await expect(exercises(page).locator(".target")).toHaveText(["Pick a starting weight", "Pick a starting weight", "Pick a starting weight"]);
});

test("a gap of 7 days previews the deload: one set fewer and 10% lighter, as the workout will prescribe it", async ({ page }) => {
  await openWeek(page, "2026-01-14", [sessionOn("2026-01-05", "A")]);
  await openPreview(page, "Session B, Next");
  await expect(page.getByText("session B preview · deload", { exact: true })).toBeVisible();
  await expect(page.getByText("6 sets · 3 moves · deload", { exact: true })).toBeVisible();
  await expect(exercises(page).locator(".last [aria-hidden]")).toHaveText(["2 × 5–10", "2 × 8–10", "2 × 8–10"]);
  await expect(exercises(page).locator(".target").first()).toHaveText("70 kg");
  await startHere(page).click();
  await expect(page.getByText(/^session B · deload · /)).toBeVisible();
  await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("70");
});

test("only the next session starts, and it opens that letter's workout; Finish and Back to this week land on This Week", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  for (const name of ["Session A, Done · Mon 5", "Session C, Open"]) {
    await slot(page, name).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(startHere(page)).toHaveCount(0);
    await expect(page.getByText("Only the next session in the rotation can start.")).toBeVisible();
    await back(page).click();
  }
  await openPreview(page, "Session B, Next");
  await expect(page.getByText("Only the next session in the rotation can start.")).toHaveCount(0);
  await expect(startHere(page)).toHaveText("Start this workout");
  await expect(startHere(page)).toHaveClass(/\bbtn-primary\b/);
  await startHere(page).click();
  await expect(page.getByText(/^session B · /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Log set" })).toBeVisible();
  await finishEarly(page);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(dayTitle(page)).toHaveText("Done for today");
  expect((await savedHistory(page)).map((s) => s.letter)).toEqual(["A", "B"]);
});

test("on a rest day, and once a session is logged today, the next session starts anyway", async ({ page }) => {
  await openWeek(page, "2026-01-09", PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Missed");
  await expect(startHere(page)).toHaveText("Start this workout anyway");
  await expect(startHere(page)).toHaveClass(/\bbtn-secondary\b/);
  await back(page).click();

  await openWeek(page, "2026-01-05", PREVIEW_SESSIONS);
  await expect(dayTitle(page)).toHaveText("Done for today");
  await openPreview(page, "Session B, Next");
  await expect(startHere(page)).toHaveText("Start this workout anyway");
});

test("the trainer's notes for the previewed letter show on its preview, and no card shows without notes", async ({ page }) => {
  await mockServer(page, "signed-in", trainerFeed(trainerNote("b", "2026-01-06", "Pause the row at the ribs.", { letter: "B" })));
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await expect(page.getByText("Pause the row at the ribs.")).toBeVisible();
  await openPreview(page, "Session B, Next");
  await expect(page.getByRole("region", { name: "Trainer notes" }).getByText("Pause the row at the ribs.")).toBeVisible();
  await back(page).click();
  await openPreview(page, "Session C, Open");
  await expect(page.getByRole("heading", { name: "Trainer notes" })).toHaveCount(0);
});

test("a preview left open over midnight shows the new day when it comes back into view", async ({ page }) => {
  await openWeek(page, "2026-01-08", PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  await expect(startHere(page)).toHaveText("Start this workout");
  await page.clock.setFixedTime(new Date("2026-01-09T12:00:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(startHere(page)).toHaveText("Start this workout anyway");
});

test("offline, the preview opens from the history on this device", async ({ page, context }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await context.setOffline(true);
  await openPreview(page, "Session B, Next");
  await expect(exercises(page).locator(".target")).toHaveText(["80 kg", "60 kg", "60 kg"]);
  await back(page).click();
  await expect(slot(page, "Session B, Next")).toBeFocused();
  await context.setOffline(false);
});

test("signed out, after Continue on this device, the preview opens and starts", async ({ page }) => {
  await mockServer(page, "signed-out");
  await page.clock.setFixedTime(new Date(`${PREVIEW_DAY}T12:00:00`));
  await page.goto("/");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await openPreview(page, "Session A, Next");
  await startHere(page).click();
  await expect(page.getByText(/^session A · /)).toBeVisible();
});

test("by keyboard: Tab to a slot, Enter opens its preview, back to the slot, each stop with a visible focus ring", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  const target = slot(page, "Session C, Open");
  await page.locator("body").focus();
  for (let i = 0; i < 8 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page);
  }
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeFocused();
  for (let i = 0; i < 4 && !(await back(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Shift+Tab");
    await expectVisibleFocus(page);
  }
  await expect(back(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(target).toBeFocused();
  await expectVisibleFocus(page);
});

test("each slot is at least a 44 px target", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  for (const name of SLOTS) {
    const box = (await slot(page, name).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test("at 320 px the preview, its cues open, fits the width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  for (const cues of await page.getByRole("button", { name: / cues$/ }).all()) await cues.click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("a preview opens at the top of the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const note = trainerNote("w", "2026-01-06", "A long week note.\n".repeat(20), { kind: "week", letter: null, weekStart: "2026-01-04" });
  await mockServer(page, "signed-in", trainerFeed(note));
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await expect(page.getByText(/^A long week note\./)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(100);
  await slot(page, "Session C, Open").click();
  await expect(page.getByText(/^A long week note\./)).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(600);
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("each Cues button names its move, a tap on the sets and reps toggles nothing, and a double tap on a slot opens its preview with every cue closed", async ({
  page,
}) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await slot(page, "Session C, Open").dblclick();
  await expect(page.getByRole("heading", { level: 1, name: "Session C" })).toBeVisible();
  const cues = exercises(page).getByRole("button", { name: /cues$/ });
  await expect(cues).toHaveCount(3);
  for (const [i, name] of ["Smith squat cues", "Chest supported row cues", "Bench press cues"].entries()) {
    await expect(cues.nth(i)).toHaveAccessibleName(name);
    await expect(cues.nth(i)).toHaveAttribute("aria-expanded", "false");
  }
  const dose = (await exercises(page).first().locator(".last [aria-hidden]").boundingBox())!;
  await page.mouse.click(dose.x + dose.width / 2, dose.y + dose.height / 2);
  await expect(cues.first()).toHaveAttribute("aria-expanded", "false");
});

test("a double tap on Start this workout ends where one tap does: the workout's heading focused, nothing selected", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  await startHere(page).dblclick();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  expect(await page.evaluate(() => String(getSelection()))).toBe("");
});

test("a double tap on the edge of Start this workout, over where the weight stepper appears, leaves the weight as prescribed", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  await startHere(page).dblclick({ position: { x: 290, y: 10 } });
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("80");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("the photo opens structured cues and returns focus after Close, Escape and a backdrop tap", async ({ page }) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    const name = "Cues & Form · Smith squat";
    const thumb = page.getByRole("button", { name });
    const dialog = page.getByRole("dialog", { name });
    await thumb.tap();
    const photo = dialog.getByRole("img");
    await expectMovePhoto(photo, "smith-squat");
    const box = await photo.boundingBox();
    if (!box) throw new Error("Missing dialog photo");
    expect(box.width).toBeGreaterThanOrEqual(320);
    expect(box.height).toBeCloseTo(box.width, 0);
    const cue = movementCues.get("smith-squat");
    if (!cue) throw new Error("Missing Smith squat cue");
    await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(["Setup", "Key points", "Common mistake"]);
    await expect(dialog).toContainText(cue.setup);
    await expect(dialog.getByRole("listitem")).toHaveText([...cue.points]);
    await expect(dialog).toContainText(cue.mistake);
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    await close.tap();
    await expect(dialog).toBeHidden();
    await expect(thumb).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(thumb).toBeFocused();
    await thumb.tap();
    await expect(dialog).toBeVisible();
    await page.touchscreen.tap(4, 4);
    await expect(dialog).toBeHidden();
    await expect(thumb).toBeFocused();
  });

  test("two quick taps on the edge of Start this workout leave the weight as prescribed", async ({ page }) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    const box = (await startHere(page).boundingBox())!;
    for (const _ of [1, 2]) await page.touchscreen.tap(box.x + 290, box.y + 10);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("80");
  });

  const touchOf = async (page: Page) => {
    const cdp = await page.context().newCDPSession(page);
    return (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  };

  test("a double tap whose first tap is held a moment still leaves the weight as prescribed", async ({ page }) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    const box = (await startHere(page).boundingBox())!;
    const [x, y] = [box.x + 290, box.y + 10];
    const touch = await touchOf(page);
    await touch("touchStart", x, y);
    await page.waitForTimeout(250);
    await touch("touchEnd");
    await page.waitForTimeout(280);
    await touch("touchStart", x, y);
    await touch("touchEnd");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("80");
  });

  test("a slow triple tap on the edge of Start this workout leaves the weight as prescribed", async ({ page }) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    const box = (await startHere(page).boundingBox())!;
    const touch = await touchOf(page);
    for (const _ of [1, 2, 3]) {
      await touch("touchStart", box.x + 290, box.y + 10);
      await page.waitForTimeout(60);
      await touch("touchEnd");
      await page.waitForTimeout(250);
    }
    await expect(page.getByLabel("Weight", { exact: true })).toHaveValue("80");
  });

  test("a second tap that turns into a scroll leaves the next assistive click working", async ({ page }) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    const box = (await startHere(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const touch = await touchOf(page);
    await page.touchscreen.tap(x, y);
    await touch("touchStart", x, y);
    for (let dy = 10; dy <= 180; dy += 20) await touch("touchMove", x, y - dy);
    await touch("touchEnd");
    await page.getByRole("button", { name: "Menu" }).dispatchEvent("click");
    await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  });
});

test("after Start this workout, a run of taps on + that the browser counts as new taps loses at most the first", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  const box = (await startHere(page).boundingBox())!;
  await page.mouse.click(box.x + 290, box.y + 10);
  const plus = (await page.getByRole("button", { name: "Increase weight" }).boundingBox())!;
  for (const _ of [1, 2, 3, 4]) await page.mouse.click(plus.x + plus.width / 2, plus.y + plus.height / 2);
  await expect(page.getByLabel("Weight", { exact: true })).toHaveValue(/^(87\.5|90)$/);
});

test("right after Start this workout, a tap the browser counts as new focuses the weight field", async ({ page }) => {
  await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
  await openPreview(page, "Session B, Next");
  const box = (await startHere(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const field = (await page.getByLabel("Weight", { exact: true }).boundingBox())!;
  await page.mouse.click(field.x + field.width / 2, field.y + field.height - 2);
  await expect(page.getByLabel("Weight", { exact: true })).toBeFocused();
});

test("at every width, a tap on the top edge of each slot opens its preview, not Progress above it", async ({ page }) => {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    for (const name of SLOTS) {
      const box = (await slot(page, name).boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + 2);
      await expect(page.getByRole("heading", { level: 1, name: name.slice(0, "Session A".length) })).toBeVisible();
      await back(page).click();
    }
  }
});

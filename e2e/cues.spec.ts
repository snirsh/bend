import { expect, test, type Locator, type Page } from "@playwright/test";
import { movementCues, type MovementCue } from "../src/app/cues.ts";
import { devFixtureCues } from "../src/app/dev-fixture.ts";
import { catalog } from "../src/plan/plan.ts";
import {
  doneSets,
  expectVisibleFocus,
  holdWrites,
  importBackup,
  localDate,
  logPrefilled,
  logSetButton,
  mockupHistory,
  openWorkout,
  releaseWrites,
  repsInput,
  savedWorkout,
  weightInput,
  writesHeard,
} from "./helpers.ts";

const HIP = "Reduce depth or range if you feel hip discomfort.";
const cueOf = (id: string): MovementCue => {
  const cue = movementCues.get(id);
  if (!cue) throw new Error(`no cue for ${id}`);
  return cue;
};
const squat = cueOf("smith-squat");
const row = cueOf("chest-supported-row");

const nameButton = (page: Page, label: string) => page.getByRole("heading", { level: 2 }).getByRole("button", { name: label, exact: true });
const cuesToggle = (page: Page) => page.getByRole("button", { name: "Cues", exact: true });
const cuesPanel = async (page: Page) => page.locator(`[id="${await cuesToggle(page).getAttribute("aria-controls")}"]`);

const expectCueText = async (scope: Locator, cue: MovementCue) => {
  await expect(scope).toContainText(cue.setup);
  await expect(scope.getByRole("listitem")).toHaveText([...cue.points]);
  await expect(scope).toContainText(cue.mistake);
};

const size = (box: { width: number; height: number } | null) => [box?.width ?? 0, box?.height ?? 0];

test("the Cues disclosure starts collapsed, opens and closes, and starts collapsed again with the next exercise's text", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await expect(page.getByRole("heading", { level: 2, name: "Squat · set 1 of 3", exact: true })).toBeVisible();
  const panel = await cuesPanel(page);
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();

  await cuesToggle(page).click();
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(HIP);
  await expectCueText(panel, squat);

  await cuesToggle(page).click();
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();

  await cuesToggle(page).click();
  await logPrefilled(page);
  await expect(page.getByRole("heading", { level: 2, name: "Row · set 1 of 3", exact: true })).toBeVisible();
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "false");
  const rowPanel = await cuesPanel(page);
  await expect(rowPanel).toBeHidden();
  await cuesToggle(page).click();
  await expectCueText(rowPanel, row);
  await expect(rowPanel).not.toContainText(HIP);
});

test("the exercise name opens a dialog with the full name, equipment, rep range and cues", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await nameButton(page, "Squat").click();
  const dialog = page.getByRole("dialog", { name: "Smith squat" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(dialog.locator("dt")).toHaveText(["Equipment", "Rep range"]);
  await expect(dialog.locator("dd")).toHaveText(["Smith machine", "5–10"]);
  await expectCueText(dialog, squat);
});

// A tap in Safari does not focus the button it lands on. A click dispatched without moving focus stands in for that tap,
// made while the weight field holds focus, so the browser alone would return focus there.
for (const [how, close] of [
  ["Close", (page: Page) => page.getByRole("dialog", { name: "Smith squat" }).getByRole("button", { name: "Close" }).click()],
  ["Escape", (page: Page) => page.keyboard.press("Escape")],
  ["a backdrop tap", (page: Page) => page.mouse.click(4, 4)],
] as const) {
  test(`${how} closes the dialog and returns focus to the name, even when opening it did not focus the name`, async ({ page }) => {
    await page.goto("/");
    await openWorkout(page);
    await expect(weightInput(page)).toBeFocused();
    await nameButton(page, "Squat").dispatchEvent("click");
    const dialog = page.getByRole("dialog", { name: "Smith squat" });
    await expect(dialog).toBeVisible();
    await close(page);
    await expect(dialog).toBeHidden();
    await expect(nameButton(page, "Squat")).toBeFocused();
  });
}

test("Tab inside the open dialog never focuses anything outside it", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await nameButton(page, "Squat").click();
  const dialog = page.getByRole("dialog", { name: "Smith squat" });
  await expect(dialog).toBeVisible();
  for (const key of ["Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    // Past the dialog's last control, focus may leave the page for the browser's own UI, which leaves the body active.
    const outside = await dialog.evaluate((d) => {
      const active = document.activeElement;
      return active && active !== document.body && !d.contains(active) ? active.outerHTML.slice(0, 80) : null;
    });
    expect(outside, `after ${key}`).toBeNull();
  }
});

/**
 * Opens the app with a workout in progress today on one exercise, or a superset with `pair`, one set logged, so a load
 * resumes it on the next set.
 */
const resumeOn = async (page: Page, id: string, name: string, pair?: { id: string; name: string }) => {
  const moves = pair ? [{ id, name }, pair] : [{ id, name }];
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const workout = {
    version: 1,
    prescription: {
      date: localDate(),
      letter: "A",
      mode: "normal",
      exercises: moves.map((m) => ({ exerciseId: m.id, name: m.name, targetSets: 2, repRange: { min: 8, max: 12 }, targetReps: 8, weight: 40 })),
    },
    order: [0, 1].flatMap((setIndex) => moves.map((m) => ({ exerciseId: m.id, setIndex, block: 0 }))),
    logged: [{ weight: 40, reps: 8, rir: 2 }],
    tags: [],
  };
  await page.evaluate(
    (workout) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(workout, "inProgress");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    workout,
  );
  await page.reload();
  const heading = page.getByRole("heading", { level: 2, name: pair ? `${pair.name} · set 1 of 2` : `${name} · set 2 of 2`, exact: true });
  await expect(heading).toBeVisible();
  return heading;
};

test("an exercise with no cue entry shows no Cues, no name button and no dialog, and logs no error", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  page.on("pageerror", (error) => errors.push(error.message));
  const heading = await resumeOn(page, "synthetic-unknown-move", "Synthetic move");
  await expect(weightInput(page)).toHaveValue("40");
  await expect(heading.getByRole("button")).toHaveCount(0);
  await expect(cuesToggle(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Synthetic move", includeHidden: true })).toHaveCount(0);
  await expect(page.locator(".cue p")).toHaveText("No cue for this move yet.");
  await expect(page.locator(".move-thumb")).toHaveText("S");
  await expect(page.locator(".move-row img, .move-row svg, .move-row canvas")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a related photo is labelled and keeps the prescribed exercise cues", async ({ page }) => {
  await resumeOn(page, "shrugs", "Shrugs");
  await page.getByRole("button", { name: "Cues & Form · Shrugs" }).click();
  const dialog = page.getByRole("dialog", { name: "Cues & Form · Shrugs" });
  await expect(dialog.getByRole("img")).toHaveAttribute("src", "/moves/seated-cable-row.webp");
  await expect(dialog).toContainText("Related exercise shown: seated cable row");
  await expect(dialog).toContainText(cueOf("shrugs").setup);
  await expect(dialog).toContainText(cueOf("shrugs").points[0]);
});

test("a move with a cue entry but no fixture cue shows its first key point on the cue card", async ({ page }) => {
  const curl = cueOf("leg-curl");
  const heading = await resumeOn(page, "leg-curl", "Leg curl");
  await expect(page.locator(".cue p")).toHaveText(curl.points[0]);
  await expect(heading.getByRole("button", { name: "Leg curl", exact: true })).toBeVisible();
  await expect(cuesToggle(page)).toBeVisible();
});

test("at 320 × 640 the collapsed Cues leave Log set on screen without scrolling, and nothing overflows sideways", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await openWorkout(page);
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await logSetButton(page).evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(640);
  expect(await noSideways()).toBe(true);

  await cuesToggle(page).click();
  await expect(await cuesPanel(page)).toBeVisible();
  expect(await noSideways()).toBe(true);

  await nameButton(page, "Squat").click();
  const box = await page.getByRole("dialog", { name: "Smith squat" }).boundingBox();
  expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 640).toBe(true);
});

test("at 320 × 640 the longest catalog name with its Cues collapsed still leaves Log set on screen", async ({ page }) => {
  const longest = catalog.reduce((a, b) => (b.name.length > a.name.length ? b : a));
  await page.setViewportSize({ width: 320, height: 640 });
  await resumeOn(page, longest.id, longest.name);
  await expect(cuesToggle(page)).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await logSetButton(page).evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(640);
});

test("at 320 × 640 a superset of the two longest names wraps its title and still leaves Log set on screen", async ({ page }) => {
  // The dev fixture renames its own moves, so the longest names come from the rest of the catalog.
  const [a, b] = catalog.filter((e) => !(e.id in devFixtureCues)).sort((x, y) => y.name.length - x.name.length);
  if (!a || !b) throw new Error("the catalog needs two moves outside the dev fixture");
  await page.setViewportSize({ width: 320, height: 640 });
  await resumeOn(page, a.id, a.name, { id: b.id, name: b.name });
  expect((await page.getByRole("heading", { level: 1 }).boundingBox())?.height ?? 0, "the title wraps to two lines").toBeGreaterThan(40);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await logSetButton(page).evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(640);
});

test("a text selection dragged out of the dialog onto the backdrop keeps it open, and a tap on the backdrop closes it", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await nameButton(page, "Squat").click();
  const dialog = page.getByRole("dialog", { name: "Smith squat" });
  const title = await dialog.getByRole("heading", { name: "Smith squat" }).boundingBox();
  if (!title) throw new Error("no dialog title");
  await page.mouse.move(title.x + 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 5 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(nameButton(page, "Squat")).toBeFocused();
});

test("the next set's dialog opens while the last set is still saving, and its write committing leaves the dialog open", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await holdWrites(page, "state");
  await logSetButton(page).click();
  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();
  await nameButton(page, "Row").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await releaseWrites(page);
  // The commit lands before the app hears of it, so wait for the app to hear it and render what follows.
  await expect.poll(() => writesHeard(page)).toBeGreaterThan(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect((await savedWorkout(page))?.logged.length).toBe(1);
  await expect(dialog).toBeVisible();
});

test("every row of the Cues toggle's 44 px box takes the tap, down to its bottom edge", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await openWorkout(page);
  const box = await cuesToggle(page).boundingBox();
  if (!box) throw new Error("no Cues toggle");
  const x = box.x + box.width / 2;
  const missed = await page.evaluate(
    ({ x, top, bottom }) => {
      const rows: number[] = [];
      for (let y = Math.ceil(top); y < bottom; y++) if (!document.elementFromPoint(x, y)?.closest(".cues-toggle")) rows.push(y);
      return rows;
    },
    { x, top: box.y, bottom: box.y + box.height },
  );
  expect(missed).toEqual([]);
  await page.mouse.click(x, box.y + box.height - 2);
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "true");
});

test("the Cues toggle, the name button and the dialog's Close button are each at least 44 × 44 px", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  const close = page.getByRole("dialog", { name: "Smith squat" }).getByRole("button", { name: "Close" });
  await nameButton(page, "Squat").click();
  await expect(close).toBeVisible();
  const boxes = {
    close: size(await close.boundingBox()),
    name: size(await nameButton(page, "Squat").boundingBox()),
    toggle: size(await cuesToggle(page).boundingBox()),
  };
  for (const [control, [w, h]] of Object.entries(boxes)) {
    expect(w, `${control} width`).toBeGreaterThanOrEqual(44);
    expect(h, `${control} height`).toBeGreaterThanOrEqual(44);
  }
});

test("keyboard only: the name opens the dialog, Escape returns to the name, Enter and Space toggle the cues, then a set logs, with a visible focus ring at every stop", async ({
  page,
}) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  const name = nameButton(page, "Squat");
  await page.locator("body").focus();
  for (let i = 0; i < 8 && !(await name.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page);
  }
  await expect(name).toBeFocused();

  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Smith squat" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(name).toBeFocused();
  await expectVisibleFocus(page);

  await page.keyboard.press("Tab");
  await expect(cuesToggle(page)).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(await cuesPanel(page)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(cuesToggle(page)).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(weightInput(page)).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("ArrowUp");
  await expect(weightInput(page)).toHaveValue("82.5");
  await page.keyboard.press("Tab");
  await expect(repsInput(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "2", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(logSetButton(page)).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(doneSets(page, "Smith squat").first()).toContainText("82.5×8");
  await expect(page.getByRole("heading", { level: 2, name: "Row · set 1 of 3", exact: true })).toBeVisible();
});

test("two quick taps on Cues open it and close it again", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await cuesToggle(page).dblclick();
  await expect(cuesToggle(page)).toHaveAttribute("aria-expanded", "false");
});

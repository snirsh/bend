import { expect, test } from "@playwright/test";
import {
  dayTitle,
  doneSets,
  holdWrites,
  importBackup,
  localDate,
  logPrefilled,
  logSetButton,
  mockupHistory,
  openWorkout,
  releaseWrites,
  repsInput,
  restTime,
  savedHistory,
  savedWorkout,
  weightInput,
} from "./helpers.ts";

test("a never-logged exercise asks for a starting weight with the field focused", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await expect(page.getByText("pick a starting weight")).toBeVisible();
  await expect(weightInput(page)).toBeFocused();
  await expect(weightInput(page)).toHaveValue("");
  await expect(weightInput(page)).toHaveAttribute("inputmode", "decimal");
  await expect(repsInput(page)).toHaveAttribute("inputmode", "numeric");
  await expect(logSetButton(page)).toBeDisabled();
  await expect(page.getByText("dev fixture", { exact: true })).toBeVisible();
});

test("prefills from last time, steps by the equipment increment, and advances in superset order", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await expect(page.getByText("session B · superset 1 of 1")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Squat · set 1 of 3" })).toBeVisible();
  await expect(weightInput(page)).toHaveValue("80");
  await expect(repsInput(page)).toHaveValue("8");
  await expect(page.getByText("last 80 × 8", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Increase weight" }).click();
  await expect(weightInput(page)).toHaveValue("82.5");
  await repsInput(page).fill("9");
  await page.getByRole("radio", { name: "1", exact: true }).click();
  await logSetButton(page).click();

  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();
  await expect(doneSets(page, "Smith squat").first()).toContainText("82.5×9");
  await expect(restTime(page)).toHaveText(/^(2:00|1:59)$/);
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "run");
  await expect(weightInput(page)).toHaveValue("60");
  await expect(repsInput(page)).toHaveValue("10");

  await logPrefilled(page);
  await expect(page.getByRole("heading", { name: "Squat · set 2 of 3" })).toBeVisible();
  // Weight follows the last set logged this session.
  await expect(weightInput(page)).toHaveValue("82.5");
});

test("RIR runs from 0 to 5+, 5+ logs 5, and the six choices fit the phone width", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await expect(page.getByRole("radio")).toHaveText(["0", "1", "2", "3", "4", "5+"]);
  await page.getByRole("radio", { name: "5 or more" }).click();
  await logSetButton(page).click();
  await expect.poll(async () => (await savedWorkout(page))?.logged).toEqual([{ weight: 80, reps: 8, rir: 5 }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

for (const width of [320, 359]) {
  test(`on a ${width} px screen every RIR segment keeps a 44 px target and nothing overflows`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto("/");
    await openWorkout(page);
    const boxes = await page.getByRole("radio").evaluateAll((items) => items.map((item) => item.getBoundingClientRect()).map(({ width, height }) => ({ width, height })));
    expect(boxes).toHaveLength(6);
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test("an imported RIR above 5 prefills 5+", async ({ page }) => {
  const history = mockupHistory();
  const [squat] = history.sessions[0]!.exercises;
  squat!.sets = squat!.sets.map((set) => ({ ...set, rir: 8 }));
  await page.goto("/");
  await importBackup(page, history);
  await openWorkout(page);
  await expect(page.getByText("last 8", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "5 or more" })).toBeChecked();
});

test("a reload mid-workout resumes at the same set with rough night kept", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await page.getByRole("switch", { name: "Rough night" }).click();
  await expect(page.getByRole("switch", { name: "Rough night" })).toBeChecked();
  await expect.poll(async () => (await savedWorkout(page))?.tags).toEqual(["rough-night"]);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Rough night" })).toBeChecked();
});

test("a malformed import is rejected with a clear error and keeps history", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByTestId("import-file").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{ nope") });
  await expect(page.getByRole("alert")).toContainText("Not a bend backup");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(weightInput(page)).toHaveValue("80");
});

test("a deload after a 1-week gap shows its badge and lighter weight", async ({ page }) => {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  await page.goto("/");
  await importBackup(page, mockupHistory(weekAgo));
  await openWorkout(page);
  await expect(page.getByText(/^session B · deload/)).toBeVisible();
  await expect(page.locator(".mode-badge")).toHaveText("deload");
  // 90% of 80 is 72, rounded down to the 2.5 kg grid.
  await expect(weightInput(page)).toHaveValue("70");
  await expect(page.getByRole("heading", { name: "Squat · set 1 of 2" })).toBeVisible();
});

test("a bridge after a 2-week gap shows the target RPE", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory(new Date(Date.now() - 18 * 86_400_000)));
  await openWorkout(page);
  await expect(page.locator(".mode-badge")).toHaveText("bridge · RPE 5");
  await expect(weightInput(page)).toHaveValue("62.5");
});

test("finishing early takes a second tap and saves only the logged sets", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await logPrefilled(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await expect(page.getByRole("heading", { name: "Session B saved" })).toBeHidden();
  await page.getByRole("button", { name: "Tap again to save 2 sets and finish" }).click();
  await expect(page.getByRole("heading", { name: "Session B saved" })).toBeVisible();
  await expect(page.getByText("2 sets · 2 moves")).toBeVisible();
  await expect(page.locator('[data-timer="cooldown"]')).toHaveAttribute("data-state", "run");
  await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "idle");
  const history = await savedHistory(page);
  expect(history.map((s) => s.letter)).toEqual(["A", "B"]);
  await page.getByRole("button", { name: "Start next session" }).click();
  await expect(page.getByText(/^session C/)).toBeVisible();
});

test("a typed weight is logged as typed, not snapped to the stepper grid", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await weightInput(page).fill("61");
  await repsInput(page).click();
  await expect(weightInput(page)).toHaveValue("61");
  await page.getByRole("button", { name: "Increase weight" }).click();
  await expect(weightInput(page)).toHaveValue("62.5");
  await weightInput(page).fill("61.25");
  await logSetButton(page).click();
  await expect(doneSets(page, "Smith squat").first()).toContainText("61.25×8");
});

test("a fast double tap on Log set logs one set", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logSetButton(page).dblclick();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(1);
});

test("a workout left unfinished on an earlier day is saved under that day and today starts fresh", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await logPrefilled(page);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(2);
  const then = await page.evaluate(() => Date.now());
  await page.clock.setSystemTime(then + 3 * 86_400_000);
  await page.reload();
  await openWorkout(page);
  await expect(page.getByText(/^session C/)).toBeVisible();
  const history = await savedHistory(page);
  expect(history.map((s) => [s.letter, s.exercises.reduce((n, e) => n + e.sets.length, 0)])).toEqual([
    ["A", 9],
    ["B", 2],
  ]);
  expect(history[1]!.date).toBe(localDate(0, new Date(then)));
});

test("a failed save is reported, and the next change saves the set it missed", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await page.evaluate(() => {
    const w = window as unknown as { transaction: IDBDatabase["transaction"] };
    w.transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = () => {
      throw new DOMException("Connection to Indexed Database server lost", "UnknownError");
    };
  });
  await logSetButton(page).click();
  await expect(page.getByRole("alert")).toContainText("not saved");
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();

  await page.evaluate(() => {
    IDBDatabase.prototype.transaction = (window as unknown as { transaction: IDBDatabase["transaction"] }).transaction;
  });
  await logPrefilled(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await savedWorkout(page))?.logged.length).toBe(2);
});

test("a set shows as logged at once while its write is pending; a reload before it commits keeps the last saved state", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(1);

  // Hold a readwrite transaction on the workout store open, so the next save waits behind it.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("bend");
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          const spin = () => (tx.objectStore("state").get("nothing").onsuccess = spin);
          spin();
          resolve();
        };
      }),
  );
  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();
  await page.getByRole("button", { name: "Log set" }).click();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Squat · set 2 of 3" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Row · set 1 of 3" })).toBeVisible();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  expect((await savedWorkout(page))?.logged.length).toBe(1);
});

test("an import that lands while the first set is still saving keeps both the set and the imported history", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await holdWrites(page, "state");
  await weightInput(page).fill("40");
  await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await importBackup(page, mockupHistory());
  await releaseWrites(page);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Menu" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export backup" }).click();
  const file = JSON.parse(await (await (await download).createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString("utf8")));
  expect(file.sessions.map((s: { letter: string }) => s.letter)).toEqual(["A"]);
  expect((await savedWorkout(page))?.logged.length).toBe(1);
});

test("Finish early while a set is still saving saves every set and leaves no workout behind", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await holdWrites(page, "state");
  await logSetButton(page).click();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(2);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: "Tap again to save 2 sets and finish" }).click();
  await releaseWrites(page);
  await expect(page.getByText("2 sets · 2 moves")).toBeVisible();
  expect(await savedWorkout(page)).toBeNull();
  expect((await savedHistory(page)).at(-1)?.exercises.map((e) => e.sets.length)).toEqual([1, 1]);
});

test("a Rough night toggle that starts after Finish early does not bring the workout back", async ({ page }) => {
  await page.goto("/");
  await importBackup(page, mockupHistory());
  await openWorkout(page);
  await logPrefilled(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await holdWrites(page, "sessions");
  await page.getByRole("button", { name: "Tap again to save 1 set and finish" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("switch", { name: "Rough night" }).click({ force: true });
  await releaseWrites(page);
  await expect(page.getByRole("heading", { name: /^Session [ABC] saved$/ })).toBeVisible();
  await page.reload();
  await expect(dayTitle(page)).toHaveText(/^(Training day|Done for today|Rest day)$/);
  expect(await savedWorkout(page)).toBeNull();
});

test("a second import while one is still running is turned away, so nothing is counted twice", async ({ page }) => {
  await page.goto("/");
  await holdWrites(page, "sessions");
  await page.getByRole("button", { name: "Menu" }).click();
  const file = { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(mockupHistory())) };
  await page.getByTestId("import-file").setInputFiles(file);
  await page.getByTestId("import-file").setInputFiles(file);
  await expect(page.getByRole("alert")).toHaveText("An import is already running.");
  await releaseWrites(page);
  await expect(page.getByRole("status").filter({ hasText: "Imported 1 session" })).toBeVisible();
  expect((await savedHistory(page)).length).toBe(1);
});

test("an import is held from the moment its file is picked, so a second pick while the first file is still being read is turned away", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const w = window as unknown as { releaseRead?: () => void };
    const text = Blob.prototype.text;
    let first = true;
    Blob.prototype.text = function (this: Blob) {
      if (!first) return text.call(this);
      first = false;
      return new Promise<void>((resolve) => (w.releaseRead = resolve)).then(() => text.call(this));
    };
  });
  await page.getByRole("button", { name: "Menu" }).click();
  const file = (name: string) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(mockupHistory())) });
  await page.getByTestId("import-file").setInputFiles(file("one.json"));
  await page.getByTestId("import-file").setInputFiles(file("two.json"));
  await expect(page.getByRole("alert")).toHaveText("An import is already running.");
  await page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());
  await expect(page.getByRole("status").filter({ hasText: "Imported 1 session" })).toBeVisible();
  expect((await savedHistory(page)).length).toBe(1);
});

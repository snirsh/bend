import { expect, test, type Page } from "@playwright/test";
import savedV1 from "../tests/fixtures/in-progress-v1.json" with { type: "json" };
import {
  GYM_DAY,
  gymPlan,
  holdWrites,
  importBackup,
  logPrefilled,
  logSetButton,
  mockServer,
  openWorkout,
  planRevision,
  releaseWrites,
  repsInput,
  savedHistory,
  savedPlanId,
  savedWorkout,
  swappableFeed,
  trainerFeed,
  weightInput,
} from "./helpers.ts";
import { serverSessions, syncedSession } from "./server-history.ts";

// Wednesday. The server holds Monday's A, so today is B: Goblet squat, Push-up, Dumbbell row, each a dumbbell move (+2 kg),
// 2 sets of 8-12. The catalog also has Split squat, with history of its own, and Inverted row, never logged.
const MONDAY_A = syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 12, 2], ["push-up", 10, 9, 2], ["dumbbell-row", 20, 10, 2], ["split-squat", 16, 10, 2]);
const OTHER = planRevision("rev-other", "Lunge", "Pull-up");

const dayList = (page: Page) => page.getByRole("region", { name: "This session" });
const rows = (page: Page) => dayList(page).locator(".day > li");
const move = (page: Page, name: string) => rows(page).filter({ has: page.getByText(name, { exact: true }) });
const chips = (page: Page, name: string) => move(page, name).getByRole("list").getByRole("listitem");
const done = (page: Page) => page.locator('.pill[data-state="done"]');
const STALE_NOTICE = "Your last change was not made: the workout was changed in another tab. The app reloaded what is saved.";
const more = (page: Page, name: string) => page.getByRole("button", { name: `More for ${name}` });
const sheet = (page: Page) => page.getByRole("dialog");
const upNext = (page: Page) => page.locator(".set-card h2");

const begin = async (page: Page, plan: unknown = gymPlan()) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, { ...trainerFeed(), activePlan: plan });
  await serverSessions(page, [MONDAY_A]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openWorkout(page);
  return answer;
};

const logAs = async (page: Page, weight: number, reps: number) => {
  const before = await done(page).count();
  await weightInput(page).fill(String(weight));
  await repsInput(page).fill(String(reps));
  // A move never logged has no RIR to start from.
  if ((await page.getByRole("radio", { checked: true }).count()) === 0) await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  await expect(done(page)).toHaveCount(before + 1);
};

/** The workout as saved, once its last write has landed. */
const saved = async (page: Page) => {
  const workout = await savedWorkout(page);
  if (!workout) throw new Error("no workout saved");
  return workout;
};

const finish = async (page: Page) => {
  await page.getByRole("button", { name: "Finish session" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
};

test("edit the last set, then undo it: the day list shows each change at once and a reload keeps it", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 8);
  await logAs(page, 26, 7);
  await expect(chips(page, "Goblet squat").nth(1)).toHaveText(/26 kg, 7 reps, miss$/);

  await more(page, "Goblet squat").click();
  await expect(sheet(page)).toContainText("26 kg × 7 · RIR");
  await page.getByRole("button", { name: /^Edit last set/ }).click();
  await expect(sheet(page).getByRole("heading", { name: "Edit last set" })).toBeVisible();
  await expect(sheet(page).getByLabel("Weight", { exact: true })).toBeFocused();
  await sheet(page).getByLabel("Reps", { exact: true }).fill("9");
  await sheet(page).getByRole("radio", { name: "1", exact: true }).click();
  await sheet(page).getByRole("button", { name: "Save set" }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(more(page, "Goblet squat")).toBeFocused();
  await expect(chips(page, "Goblet squat").nth(1)).toHaveText(/26 kg, 9 reps, hit$/);
  await expect
    .poll(async () => (await saved(page)).logged)
    .toEqual([
      { weight: 26, reps: 8, rir: 2 },
      { weight: 26, reps: 9, rir: 1 },
    ]);

  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Undo last set" }).click();
  await expect(done(page)).toHaveCount(1);
  await expect(upNext(page)).toHaveText("Goblet squat · set 2 of 2");
  await expect.poll(async () => (await saved(page)).logged.length).toBe(1);
  await page.reload();
  await expect(done(page)).toHaveCount(1);
  await expect(upNext(page)).toHaveText("Goblet squat · set 2 of 2");
});

test("offline, a skipped move records nothing: it shows skipped through a reload, Finished leaves it out and projects the rest", async ({ page, context }) => {
  await begin(page);
  // The sheet's code loads on first open. offline.spec.ts opens it first offline, from the service worker's cache; the dev
  // server has none, so it opens once online here.
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Close" }).click();
  await page.waitForLoadState("networkidle");
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await context.setOffline(true);
  await logAs(page, 26, 12);
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Skip Dumbbell row" }).click();
  await expect(move(page, "Dumbbell row")).toHaveAttribute("data-state", "skipped");
  await expect(move(page, "Dumbbell row")).toContainText("skipped");
  await expect(more(page, "Dumbbell row")).toBeFocused();
  await expect(chips(page, "Dumbbell row")).toHaveCount(0);
  await expect.poll(async () => (await saved(page)).dropped).toEqual([{ kind: "skipped", exerciseId: "dumbbell-row" }]);

  // The dev server needs the network to reload; the server stays unreachable. offline.spec.ts reloads offline on the cache.
  await context.setOffline(false);
  await page.reload();
  await expect(move(page, "Dumbbell row")).toHaveAttribute("data-state", "skipped");
  await logAs(page, 26, 12);
  await logAs(page, 10, 10);
  await logAs(page, 10, 10);
  await expect(page.getByRole("heading", { level: 1, name: "All sets logged" })).toBeVisible();
  await finish(page);
  const logged = page.getByRole("region", { name: "Logged" }).getByRole("listitem");
  await expect(logged).toHaveCount(2);
  await expect(logged.filter({ hasText: "Goblet squat" })).toContainText("Next time 28 kg × 8 × 2");
  await expect(logged.filter({ hasText: "Push-up" })).toContainText("Next time 10 kg × 11 × 2");
  const today = (await savedHistory(page)).find((s) => s.date === "2026-01-07");
  expect(today?.exercises.map((e) => e.exerciseId)).toEqual(["goblet-squat", "push-up"]);
});

test("a skipped move goes back in from its more button", async ({ page }) => {
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect(move(page, "Push-up")).toHaveAttribute("data-state", "skipped");
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Put Push-up back" }).click();
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Dumbbell row/, /^Push-up/]);
  await expect(chips(page, "Push-up")).toHaveCount(2);
});

test("reorder by keyboard: moves not started change places, focus stays on the button, and the new order runs", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  const dialog = sheet(page);
  await expect(dialog.getByRole("listitem")).toHaveText(["Push-up", "Dumbbell row"]);
  await expect(dialog.getByRole("button", { name: "Move Push-up down" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("listitem")).toHaveText(["Dumbbell row", "Push-up"]);
  await expect(dialog.getByRole("button", { name: "Move Push-up down" })).toBeFocused();
  await expect(dialog.getByRole("status")).toHaveText("Push-up moved to 2 of 2.");
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Dumbbell row/, /^Push-up/]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(more(page, "Push-up")).toBeFocused();

  await logAs(page, 26, 12);
  await expect(upNext(page)).toHaveText("Dumbbell row · set 1 of 2");
  await expect.poll(async () => (await saved(page)).logged.length).toBe(2);
  await page.reload();
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Dumbbell row/, /^Push-up/]);
  await expect(upNext(page)).toHaveText("Dumbbell row · set 1 of 2");
});

test("an extra set is judged against the same target, survives a reload and is saved with the others", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 8);
  await logAs(page, 26, 8);
  await expect(upNext(page)).toHaveText("Push-up · set 1 of 2");
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(upNext(page)).toHaveText("Goblet squat · set 3 of 3");
  await expect(chips(page, "Goblet squat")).toHaveCount(3);
  await expect.poll(async () => (await saved(page)).order.length).toBe(7);
  await page.reload();
  await expect(upNext(page)).toHaveText("Goblet squat · set 3 of 3");
  await logAs(page, 26, 7);
  await expect(chips(page, "Goblet squat").nth(2)).toHaveText(/26 kg, 7 reps, miss$/);
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Remove the added set" }).click();
  await expect(chips(page, "Goblet squat")).toHaveCount(3);
  for (const [w, r] of [
    [10, 10],
    [10, 10],
    [20, 11],
    [20, 11],
  ] as const)
    await logAs(page, w, r);
  await finish(page);
  const today = (await savedHistory(page)).find((s) => s.date === "2026-01-07");
  expect(today?.exercises.find((e) => e.exerciseId === "goblet-squat")?.sets).toHaveLength(3);
});

test("swap: the new move logs under its own id with targets from its own history, and the old one records nothing", async ({ page }) => {
  await begin(page);
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  const choices = sheet(page).getByRole("list", { name: "Moves to swap in" }).getByRole("listitem");
  await expect(choices).toHaveText([/^Split squat/, /^Inverted row/]);
  await expect(choices.nth(0)).toContainText("plan swap16 kg × 11 × 2");
  await expect(choices.nth(1)).toContainText("8 × 2 · pick a weight");
  await choices.filter({ hasText: "Split squat" }).getByRole("button").click();
  await expect(sheet(page)).toBeHidden();
  await expect(move(page, "Split squat")).toContainText("in place of Goblet squat");
  await expect(move(page, "Split squat")).toContainText("16 kg × 11 × 2");
  await expect(more(page, "Split squat")).toBeFocused();
  await expect(upNext(page)).toHaveText("Split squat · set 1 of 2");
  await expect(weightInput(page)).toHaveValue("16");
  await expect(page.getByText("Goblet squat", { exact: true })).toHaveCount(0);

  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  await sheet(page)
    .getByRole("button", { name: /^Inverted row/ })
    .click();
  await expect(move(page, "Inverted row")).toContainText("pick a weight");
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(2);

  await page.reload();
  await expect(move(page, "Split squat")).toContainText("in place of Goblet squat");
  for (const [w, r] of [
    [16, 11],
    [16, 11],
    [10, 10],
    [10, 10],
    [18, 9],
    [18, 9],
  ] as const)
    await logAs(page, w, r);
  await finish(page);
  const logged = page.getByRole("region", { name: "Logged" }).getByRole("listitem");
  await expect(logged).toHaveText([/^Split squat/, /^Push-up/, /^Inverted row/]);
  // Next time is day B as the plan has it: the moves swapped in are not on it, so only Push-up projects.
  await expect(logged.filter({ hasText: "Push-up" })).toContainText("Next time");
  await expect(logged.filter({ hasText: "Split squat" })).not.toContainText("Next time");
  const today = (await savedHistory(page)).find((s) => s.date === "2026-01-07");
  expect(today?.exercises.map((e) => e.exerciseId)).toEqual(["split-squat", "push-up", "inverted-row"]);
});

test("a swap goes back to the day's own move, which keeps its own target", async ({ page }) => {
  await begin(page);
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  await sheet(page)
    .getByRole("button", { name: /^Inverted row/ })
    .click();
  await more(page, "Inverted row").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  const back = sheet(page).getByRole("button", { name: /^Dumbbell row/ });
  await expect(back).toContainText("planned");
  await back.click();
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Push-up/, /^Dumbbell row/]);
  await expect(move(page, "Dumbbell row")).toContainText("20 kg × 11 × 2");
  await expect(move(page, "Dumbbell row")).not.toContainText("in place of");
  await expect(more(page, "Dumbbell row")).toBeFocused();
});

test("an import before the first set keeps a skip, and the reload resumes the same workout", async ({ page }) => {
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(1);
  await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T12:00:00.000Z", sessions: [] });
  await expect(move(page, "Push-up")).toHaveAttribute("data-state", "skipped");
  await page.reload();
  await expect(move(page, "Push-up")).toHaveAttribute("data-state", "skipped");
});

test("a plan that arrives after a skip and a swap leaves the workout as the lifter changed it", async ({ page, context }) => {
  const answer = await begin(page);
  await logAs(page, 26, 12);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  await sheet(page)
    .getByRole("button", { name: /^Inverted row/ })
    .click();

  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(2);

  answer({ ...trainerFeed(), activePlan: OTHER });
  await context.setOffline(true);
  await context.setOffline(false);
  // The device has taken the new plan, and the workout is still the one the lifter changed.
  await expect.poll(() => savedPlanId(page)).toBe("rev-other");
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Inverted row/, /^Push-up/]);
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/trainer/feed");
  await page.reload();
  await reread;
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Inverted row/, /^Push-up/]);
  await expect(page.getByText("Lunge")).toHaveCount(0);
});

test("a double tap acts once: the second tap is not carried onto the next view or the screen under the sheet", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  const doubleTap = async (name: string) => {
    const box = await page.getByRole("button", { name }).boundingBox();
    if (!box) throw new Error(`no ${name} button`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(150);
    // The second tap of a double tap, as the browser counts it.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  };
  await more(page, "Dumbbell row").click();
  await doubleTap("Swap for another move");
  await expect(sheet(page).getByRole("list", { name: "Moves to swap in" })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(sheet(page)).toBeVisible();
  expect((await saved(page)).dropped).toEqual([]);
  await page.keyboard.press("Escape");

  await more(page, "Goblet squat").click();
  await doubleTap("Undo last set");
  await expect(sheet(page)).toBeHidden();
  await expect(done(page)).toHaveCount(0);
  await expect(repsInput(page)).not.toBeFocused();
});

test("a screen reader hears what each change did, and focus comes back to the control that led there", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  const status = page.locator("main > p.sr[role=status]");
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("button", { name: "Swap for another move" })).toBeFocused();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect(status).toHaveText("Push-up skipped.");
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(status).toHaveText("Set added to Goblet squat.");
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Undo last set" }).click();
  await expect(status).toHaveText("Last set taken back.");
  await expect(more(page, "Goblet squat")).toBeFocused();

  // Close and a tap on the backdrop close the sheet and change nothing.
  await more(page, "Dumbbell row").click();
  await sheet(page).getByRole("button", { name: "Close" }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(more(page, "Dumbbell row")).toBeFocused();
  await more(page, "Dumbbell row").click();
  // The sheet opens once its code has loaded: tap the backdrop once it is there.
  await expect(sheet(page)).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(sheet(page)).toBeHidden();
});

test("a weight typed on the set card stays when a set is added to that move", async ({ page }) => {
  await begin(page);
  await weightInput(page).fill("27");
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(upNext(page)).toHaveText("Goblet squat · set 1 of 3");
  await expect(weightInput(page)).toHaveValue("27");
});

test("a workout changed before its first set resumes on reload, and Back drops it", async ({ page }) => {
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(1);
  await page.reload();
  await expect(move(page, "Push-up")).toHaveAttribute("data-state", "skipped");
  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await expect.poll(() => savedWorkout(page)).toBeNull();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
});

test("a workout saved by the version 1 app resumes with every set, its plan and its history, and saves as version 2", async ({ page }) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: OTHER });
  await serverSessions(page, [MONDAY_A]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect.poll(async () => (await savedHistory(page)).length).toBe(1);
  await page.evaluate(
    (record) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(record, "inProgress");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    savedV1,
  );
  await page.reload();

  await expect(page.getByText(/^session B/)).toBeVisible();
  await expect(chips(page, "Goblet squat")).toHaveText([/26 kg, 8 reps, hit$/, /26 kg, 7 reps, miss$/]);
  await expect(chips(page, "Push-up").nth(0)).toHaveText(/10 kg, 10 reps, hit$/);
  await expect(upNext(page)).toHaveText("Push-up · set 2 of 2");
  // Its plan snapshot, not the trainer plan on the device; its history gives the last line.
  await expect(page.getByText("Lunge")).toHaveCount(0);
  await expect(page.locator(".set-card")).toContainText("last 10 × 9");
  await expect(page.getByRole("switch", { name: "Rough night" })).toBeChecked();

  await logAs(page, 10, 10);
  await expect.poll(async () => (await saved(page)).version).toBe(2);
  expect((await saved(page)).logged).toHaveLength(4);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
  const sync = page.getByRole("link", { name: "Sync to Apple Health", exact: true });
  await expect(sync).toBeVisible();
  const url = new URL(await sync.evaluate((link: HTMLAnchorElement) => link.href));
  expect(JSON.parse(url.searchParams.get("text") ?? "null")).toMatchObject({
    letter: "B",
    startedAt: new Date(GYM_DAY.getTime() - 45 * 60_000).toISOString(),
    durationMinutes: 45,
    sets: 4,
  });
  const today = (await savedHistory(page)).find((s) => s.date === "2026-01-07");
  expect(today).toEqual({
    date: "2026-01-07",
    letter: "B",
    tags: ["rough-night"],
    exercises: [
      { exerciseId: "goblet-squat", sets: savedV1.logged.slice(0, 2) },
      { exerciseId: "push-up", sets: [savedV1.logged[2], { weight: 10, reps: 10, rir: 2 }] },
    ],
  });
});

test("a workout saved by a newer app does not open, and stays stored for that app", async ({ page }) => {
  await page.clock.setFixedTime(GYM_DAY);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const newer = { ...savedV1, version: 3 };
  await page.evaluate(
    (record) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(record, "inProgress");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    newer,
  );
  await page.reload();
  await expect(page.getByRole("alert")).toHaveText(/save version 3.*Update the app/);
  expect(await savedWorkout(page)).toEqual(newer);
});

test("the same change made twice is said twice: opening the sheet clears the last message", async ({ page }) => {
  await begin(page);
  const status = page.locator("main > p.sr[role=status]");
  for (let i = 0; i < 2; i++) {
    await more(page, "Push-up").click();
    await expect(status).toHaveText("");
    await page.getByRole("button", { name: "Add a set" }).click();
    await expect(status).toHaveText("Set added to Push-up.");
  }
  await expect(chips(page, "Push-up")).toHaveCount(4);
});

test("a change while the session is being saved is refused in the sheet, which says so and stays open", async ({ page }) => {
  await begin(page);
  for (const [w, r] of [
    [26, 12],
    [26, 12],
    [10, 10],
    [10, 10],
    [20, 11],
    [20, 11],
  ] as const)
    await logAs(page, w, r);
  await holdWrites(page, "sessions");
  await page.getByRole("button", { name: "Finish session" }).click();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(sheet(page).getByRole("alert")).toHaveText("Not changed: the session is being saved. Try again once it has saved.");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await releaseWrites(page);
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
  const today = (await savedHistory(page)).find((s) => s.date === "2026-01-07");
  expect(today?.exercises.find((e) => e.exerciseId === "push-up")?.sets).toHaveLength(2);
});

test("the swap picker shows the sets the swap keeps, with the new move's own weight and reps", async ({ page }) => {
  const plan = gymPlan();
  await begin(page, { ...plan, plan: { ...plan.plan, catalog: plan.plan.catalog.map((e) => (e.id === "split-squat" ? { ...e, sets: 4 } : e)) } });
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Swap for another move" }).click();
  const choice = sheet(page).getByRole("button", { name: /^Split squat/ });
  await expect(choice).toContainText("16 kg × 11 × 2");
  await choice.click();
  await expect(move(page, "Split squat")).toContainText("16 kg × 11 × 2");
  await expect(chips(page, "Split squat")).toHaveCount(2);
});

test("a set logged and taken back leaves the workout as it started: an import prescribes it again, and a reload lands on This Week", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Undo last set" }).click();
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(0);
  // Tuesday's B makes today C: the workout is prescribed again, and the B one stored before is not resumed.
  await importBackup(page, {
    app: "bend",
    schemaVersion: 1,
    exportedAt: "2026-01-07T12:00:00.000Z",
    sessions: [{ date: "2026-01-06", letter: "B", tags: [], exercises: [{ exerciseId: "push-up", sets: [{ weight: 10, reps: 10, rir: 2 }] }] }],
  });
  await expect(page.getByText(/^session C/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
});

test("a reorder refused while the session is being saved moves nothing and says so", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await holdWrites(page, "sessions");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await page.keyboard.press("Escape");
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  await page.getByRole("button", { name: "Move Push-up down" }).click();
  await expect(sheet(page).getByRole("alert")).toHaveText("Not changed: the session is being saved. Try again once it has saved.");
  await expect(sheet(page).getByRole("listitem")).toHaveText(["Push-up", "Dumbbell row"]);
  await expect(sheet(page).getByRole("status")).toHaveText("");
  await releaseWrites(page);
});

test("a workout on a trainer plan with a week minimum resumes after a reload", async ({ page }) => {
  const plan = gymPlan();
  await begin(page, { ...plan, plan: { ...plan.plan, minSessionsPerWeek: 2 } });
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  await page.reload();
  await expect(done(page)).toHaveCount(1);
  await expect(upNext(page)).toHaveText("Goblet squat · set 2 of 2");
});

test("when the sheet's code cannot load, the workout says so, and a later tap opens it", async ({ page }) => {
  await begin(page);
  const blocked = (url: URL) => url.pathname.includes("WorkoutSheet");
  await page.route(blocked, (route) => route.abort("internetdisconnected"));
  await more(page, "Push-up").click();
  await expect(page.getByRole("alert")).toHaveText("This move’s options could not load. Check the connection, then tap its “more” button again.");
  await expect(sheet(page)).toHaveCount(0);
  await page.unroute(blocked);
  await more(page, "Push-up").click();
  await expect(sheet(page)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("reorder keeps focus on the pressed button when a move's id holds a quote", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const plan = gymPlan();
  const quoted = (id: string | undefined) => (id === "dumbbell-row" ? 'dumbbell"row' : id);
  await begin(page, {
    ...plan,
    plan: {
      ...plan.plan,
      catalog: plan.plan.catalog.map((e) => ({ ...e, id: quoted(e.id) })),
      days: Object.fromEntries(Object.entries(plan.plan.days).map(([k, d]) => [k, { ...d, blocks: d.blocks.map((b) => ({ ...b, exercise: quoted(b.exercise) })) }])),
    },
  });
  await logAs(page, 26, 12);
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  await page.getByRole("button", { name: "Move Dumbbell row up" }).click();
  await expect(sheet(page).getByRole("listitem")).toHaveText(["Dumbbell row", "Push-up"]);
  await expect(page.getByRole("button", { name: "Move Dumbbell row up" })).toBeFocused();
  expect(errors).toEqual([]);
});

test("Undo in a tab that missed another tab's set keeps that set and shows the saved workout", async ({ page, context }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // A second tab opens the same workout, one set logged.
  const stale = await context.newPage();
  await stale.clock.setFixedTime(GYM_DAY);
  await stale.goto("/");
  await expect(done(stale)).toHaveCount(1);
  // The first tab logs a second set.
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(2);
  // The second tab, still on one set, takes it back.
  await more(stale, "Goblet squat").click();
  await stale.getByRole("button", { name: "Undo last set" }).click();
  await expect(stale.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(stale)).toHaveCount(2);
  expect((await saved(page)).logged).toHaveLength(2);
  await page.reload();
  await expect(done(page)).toHaveCount(2);
});

test("a tab whose workout another tab finished leaves it for This Week, and the finished workout stays finished", async ({ page, context }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  const stale = await context.newPage();
  await stale.clock.setFixedTime(GYM_DAY);
  await stale.goto("/");
  await expect(done(stale)).toHaveCount(1);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B saved" })).toBeVisible();
  await expect.poll(() => savedWorkout(page)).toBeNull();

  await more(stale, "Goblet squat").click();
  await stale.getByRole("button", { name: "Add a set" }).click();
  await expect(stale.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(stale.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  // It loaded again from storage: today's session is done, so it does not offer B again.
  await expect(stale.getByRole("heading", { level: 2, name: "Done for today" })).toBeVisible();
  expect(await savedWorkout(page)).toBeNull();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
});

test("after a set that was not saved, a change from the sheet saves the workout as shown", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // The next write to the workout fails once.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore) {
      IDBObjectStore.prototype.put = put;
      throw new DOMException("synthetic write failure", "UnknownError");
    } as IDBObjectStore["put"];
  });
  await logAs(page, 26, 12);
  await expect(page.getByRole("alert")).toContainText("Your last change was not saved");
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(done(page)).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(2);
  expect((await saved(page)).order.filter((o) => o.exerciseId === "goblet-squat")).toHaveLength(3);
});

test("a tab left open overnight takes up the workout another tab started today, and writes nothing over it", async ({ page, context }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // The next day another tab opens: it saves yesterday's workout, starts today's and logs two sets.
  const today = await context.newPage();
  await today.clock.setFixedTime(new Date("2026-01-08T12:00:00"));
  await today.goto("/");
  await openWorkout(today);
  await logPrefilled(today);
  await logPrefilled(today);
  // The first tab, still on yesterday's workout, adds a set now.
  await page.clock.setFixedTime(new Date("2026-01-08T12:00:00"));
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(page.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(page)).toHaveCount(2);
  expect((await saved(page)).logged).toHaveLength(2);
  expect((await saved(page)).order.length).toBe((await saved(today)).order.length);
});

test("the same notice twice is announced twice, and a sheet change that was not saved clears what the status line said", async ({ page }) => {
  await begin(page);
  const failNextWrite = () =>
    page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("synthetic write failure", "UnknownError");
      } as IDBObjectStore["put"];
    });
  const status = page.locator("main > p.sr[role=status]");
  await failNextWrite();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Your last change was not saved");
  await expect(status).toHaveText("");
  const first = await alert.elementHandle();
  await failNextWrite();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect.poll(() => first?.evaluate((e) => e.isConnected)).toBe(false);
  await expect(alert).toContainText("Your last change was not saved");
});

test("Back that could not discard the workout still lets the next workout's changes save", async ({ page }) => {
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(1);
  await page.evaluate(() => {
    const del = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore) {
      IDBObjectStore.prototype.delete = del;
      throw new DOMException("synthetic delete failure", "UnknownError");
    } as IDBObjectStore["delete"];
  });
  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByRole("alert")).toContainText("Leaving the workout was not saved");
  await openWorkout(page);
  await more(page, "Dumbbell row").click();
  await page.getByRole("button", { name: "Skip Dumbbell row" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toEqual([{ kind: "skipped", exerciseId: "dumbbell-row" }]);
  await expect(page.getByText(STALE_NOTICE)).toHaveCount(0);
  await expect(move(page, "Push-up")).not.toHaveAttribute("data-state", "skipped");
});

/** Opens a second tab on the same workout, after the first tab has logged `sets` sets. */
const staleTab = async (page: Page, context: import("@playwright/test").BrowserContext) => {
  const stale = await context.newPage();
  await stale.clock.setFixedTime(GYM_DAY);
  await stale.goto("/");
  await expect(done(stale)).toHaveCount(await done(page).count());
  return stale;
};

test("Log set and Finish in a tab that missed another tab's set are refused, and nothing is lost", async ({ page, context }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  const stale = await staleTab(page, context);
  await logAs(page, 26, 11);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(2);

  // Log set in the stale tab is refused: the tab loads the saved workout, two sets, and says why.
  await logSetButton(stale).click();
  await expect(stale.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(stale)).toHaveCount(2);
  expect((await saved(page)).logged).toHaveLength(2);

  // The first tab logs a third set; Finish early in the second, now one set behind, stores nothing.
  await logAs(page, 10, 10);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(3);
  await stale.getByRole("button", { name: "Menu" }).click();
  await stale.getByRole("button", { name: "Finish early" }).click();
  await stale.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(stale.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(stale)).toHaveCount(3);
  expect((await savedHistory(page)).filter((s) => s.date === "2026-01-07")).toEqual([]);
  expect((await saved(page)).logged).toHaveLength(3);
});

test("Back from a fresh workout over a record left from another day, then a set: the set saves", async ({ page }) => {
  // Day one: a move skipped, nothing logged, the app closed.
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(1);
  // Day two: that record is still stored. Start, Back, Start, Log set.
  await page.clock.setFixedTime(new Date("2026-01-08T12:00:00"));
  await page.reload();
  await openWorkout(page);
  await page.getByRole("button", { name: "This week" }).click();
  await openWorkout(page);
  await logPrefilled(page);
  await expect(page.getByText(STALE_NOTICE)).toHaveCount(0);
  await page.reload();
  await expect(done(page)).toHaveCount(1);
});

test("a write that fails late does not get the change after it refused", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // The next readwrite transaction on "state" aborts at its put, and the app hears the abort 400 ms later.
  await page.evaluate(() => {
    const w = window as unknown as { alerts: string[] };
    w.alerts = [];
    new MutationObserver(() => {
      for (const a of document.querySelectorAll("[role=alert]")) if (a.textContent && !w.alerts.includes(a.textContent)) w.alerts.push(a.textContent);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>) {
      const tx = transaction.apply(this, args);
      if (args[1] !== "readwrite" || ![args[0]].flat().includes("state")) return tx;
      IDBDatabase.prototype.transaction = transaction;
      for (const name of ["onabort", "onerror"] as const) {
        let heard: ((this: IDBTransaction, e: Event) => unknown) | null = null;
        Object.defineProperty(tx, name, {
          configurable: true,
          get: () => heard,
          set: (h) => {
            heard = h;
          },
        });
        tx.addEventListener(name.slice(2), (e) => setTimeout(() => heard?.call(tx, e), 400));
      }
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
        if (this.transaction !== tx) return put.apply(this, a);
        IDBObjectStore.prototype.put = put;
        const request = put.apply(this, a);
        tx.abort();
        return request;
      } as IDBObjectStore["put"];
      return tx;
    } as IDBDatabase["transaction"];
  });
  await logAs(page, 26, 11);
  await page.getByRole("switch", { name: "Rough night" }).click();
  await expect.poll(async () => (await saved(page)).tags, { timeout: 5000 }).toEqual(["rough-night"]);
  expect((await saved(page)).logged).toHaveLength(2);
  await expect(page.getByText(STALE_NOTICE)).toHaveCount(0);
  const alerts = await page.evaluate(() => (window as unknown as { alerts: string[] }).alerts);
  expect(alerts.some((a) => a.startsWith("Your last change was not saved"))).toBe(true);
});

test("a stale reload that lands on the failed screen does not show its notice on a later load", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // A newer app saves the workout in a shape this one cannot read.
  const putRecord = (record: unknown) =>
    page.evaluate(
      (r) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("bend");
          open.onsuccess = () => {
            const tx = open.result.transaction("state", "readwrite");
            if (r === null) tx.objectStore("state").delete("inProgress");
            else tx.objectStore("state").put(r, "inProgress");
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
        }),
      record,
    );
  await putRecord({ ...(await saved(page)), version: 3, logged: [] });
  await logSetButton(page).click();
  await expect(page.getByText("could not open storage")).toBeVisible();
  await putRecord(null);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await expect(page.getByText(STALE_NOTICE)).toHaveCount(0);
});

test("starting the next workout clears a stale notice", async ({ page, context }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  const stale = await staleTab(page, context);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect.poll(() => savedWorkout(page)).toBeNull();
  await logSetButton(stale).click();
  await expect(stale.getByRole("alert")).toHaveText(STALE_NOTICE);
  await openWorkout(stale);
  await expect(stale.getByText(STALE_NOTICE)).toHaveCount(0);
});

test("changes made back to back all save, none refused as another tab's", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // Log set, Rough night and a reorder, while each write's commit reaches the app late, as on a phone's slow flush.
  await holdWrites(page, "state");
  await logSetButton(page).click();
  await page.getByRole("switch", { name: "Rough night" }).click();
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  await page.getByRole("button", { name: "Move Push-up down" }).click();
  await page.keyboard.press("Escape");
  await releaseWrites(page);
  await expect.poll(async () => (await saved(page)).order.map((o) => o.exerciseId).at(-1)).toBe("push-up");
  expect((await saved(page)).logged).toHaveLength(2);
  expect((await saved(page)).tags).toEqual(["rough-night"]);
  await expect(page.getByText(STALE_NOTICE)).toHaveCount(0);
});

/** Makes the next write to the workout fail once, as a full or failing disk would. */
const failNextWrite = (page: Page) =>
  page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore) {
      IDBObjectStore.prototype.put = put;
      throw new DOMException("synthetic write failure", "UnknownError");
    } as IDBObjectStore["put"];
  });

test("Back after an Undo that was not saved keeps the stored set: the workout opens again with it", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  await failNextWrite(page);
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Undo last set" }).click();
  await expect(page.getByRole("alert")).toContainText("Your last change was not saved");
  await expect(done(page)).toHaveCount(0);
  await page.getByRole("button", { name: "This week" }).click();
  await expect(done(page)).toHaveCount(1);
  expect((await saved(page)).logged).toHaveLength(1);
});

test("Back over a workout another tab has logged a set in keeps that set and loads it", async ({ page, context }) => {
  await begin(page);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Skip Push-up" }).click();
  await expect.poll(async () => (await saved(page)).dropped).toHaveLength(1);
  const other = await staleTab(page, context);
  await logAs(other, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(page)).toHaveCount(1);
  expect((await saved(page)).logged).toHaveLength(1);
});

test("a reorder whose save fails says so inside the open sheet, and the next move saves the order shown", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  await failNextWrite(page);
  await page.getByRole("button", { name: "Move Push-up down" }).click();
  await expect(sheet(page).getByRole("alert")).toContainText("Your last change was not saved");
  await expect(sheet(page).getByRole("status")).toHaveText("");
  await expect(sheet(page).getByRole("listitem")).toHaveText(["Dumbbell row", "Push-up"]);
  await page.getByRole("button", { name: "Move Dumbbell row down" }).click();
  await expect.poll(async () => (await saved(page)).order.map((o) => o.exerciseId).slice(2)).toEqual(["push-up", "push-up", "dumbbell-row", "dumbbell-row"]);
});

test("Back from a workout that saved nothing, after another tab saved one, loads that tab's workout before a set can be lost", async ({ page, context }) => {
  await begin(page);
  // Nothing changed in this tab, so nothing is stored. Another tab starts the same day's workout and logs a set.
  const other = await context.newPage();
  await other.clock.setFixedTime(GYM_DAY);
  await other.goto("/");
  await openWorkout(other);
  await logAs(other, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(done(page)).toHaveCount(1);
});

test("a save that fails in the sheet after an earlier notice cleared is still shown there", async ({ page }) => {
  await begin(page);
  await logAs(page, 26, 12);
  await expect.poll(async () => (await saved(page)).logged).toHaveLength(1);
  // A notice is on the page when the sheet opens.
  await failNextWrite(page);
  await more(page, "Goblet squat").click();
  await page.getByRole("button", { name: "Add a set" }).click();
  await expect(page.getByRole("alert")).toContainText("Your last change was not saved");
  await more(page, "Push-up").click();
  await page.getByRole("button", { name: "Reorder moves" }).click();
  // A move that saves clears it; the next one fails while the sheet is still open.
  await page.getByRole("button", { name: "Move Push-up down" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await failNextWrite(page);
  await page.getByRole("button", { name: "Move Push-up up" }).click();
  await expect(sheet(page).getByRole("alert")).toContainText("Your last change was not saved");
  await expect(sheet(page).getByRole("status")).toHaveText("");
});

import { expect, test, type Page } from "@playwright/test";
import savedV1 from "../tests/fixtures/in-progress-v1.json" with { type: "json" };
import {
  GYM_DAY,
  gymPlan,
  logSetButton,
  mockServer,
  openWorkout,
  planRevision,
  repsInput,
  savedHistory,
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
const more = (page: Page, name: string) => page.getByRole("button", { name: `More for ${name}` });
const sheet = (page: Page) => page.getByRole("dialog");
const upNext = (page: Page) => page.locator(".set-card h2");

const begin = async (page: Page) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in");
  const answer = await swappableFeed(page, { ...trainerFeed(), activePlan: gymPlan() });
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

  answer({ ...trainerFeed(), activePlan: OTHER });
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/trainer/feed");
  await context.setOffline(true);
  await context.setOffline(false);
  await read;
  await page.reload();
  await expect(rows(page)).toHaveText([/^Goblet squat/, /^Inverted row/, /^Push-up/]);
  await expect(page.getByText("Lunge")).toHaveCount(0);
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

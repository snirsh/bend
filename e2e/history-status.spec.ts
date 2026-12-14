import { expect, test, type Page } from "@playwright/test";
import { fakePasskey, finishEarly, mockServer, openWorkout, tab } from "./helpers.ts";
import { serverSessions, sheetSession, spreadsheet, syncedSession } from "./server-history.ts";

// Wednesday. Monday's A was synced from another device, so today is B.
const WEDNESDAY = new Date("2026-01-07T12:00:00");

/**
 * Two spreadsheet sessions in December and one on Tuesday, a B the engine must not count, then Monday's A from the app.
 * If the engine read the spreadsheet, Up next would be C and This Week would count two sessions done.
 */
const ROWS = () => [
  sheetSession(
    1,
    "2025-12-15",
    "A",
    [
      "goblet-squat",
      "Goblet squat",
      [
        ["16", 10],
        ["18.5", 8],
      ],
    ],
    [null, "Push-up", [["1", 15]]],
  ),
  sheetSession(2, "2025-12-17", null, ["dumbbell-row", "Dumbbell row", [["22.50", 10]]]),
  syncedSession(3, "2026-01-05", "A", ["smith-squat", 80, 8, 2], ["chest-supported-row", 60, 10, 2], ["bench-press", 60, 8, 2]),
  sheetSession(4, "2026-01-06", "B", ["goblet-squat", "Goblet squat", [["20", 8]]]),
];

const LOADED = "4 sessions · 3 from your spreadsheet";

const progressHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Progress" });
const historyLine = (page: Page) => page.locator(".history-line");

const openProgress = async (page: Page) => {
  await tab(page, "History").click();
  await expect(progressHeading(page)).toBeVisible();
};

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(WEDNESDAY);
});

test("Progress lists the spreadsheet sessions with the app's, labelled, and This Week and Up next count only the app's", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, ROWS());
  await page.goto("/");
  await expect(page.getByText(/· 1 done ·/)).toBeVisible();

  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
  const rows = page
    .getByRole("list")
    .filter({ has: page.locator(".history-row") })
    .getByRole("button");
  await expect(rows).toHaveText([
    /^Jan 6 Session B Spreadsheet 1 set$/,
    /^Jan 5 Session A 3 sets$/,
    /^Dec 17, 2025 Session Spreadsheet 1 set$/,
    /^Dec 15, 2025 Session A Spreadsheet 3 sets$/,
  ]);
  await expect(rows.first()).toHaveAccessibleName("Jan 6, Session B, Spreadsheet, 1 set");
  await expect(page.getByRole("radio", { name: /^Goblet squat, latest 20 kg for 8 reps$/ })).toBeVisible();

  await rows.last().click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeVisible();
  await expect(page.getByText("Dec 15, 2025 · from your spreadsheet · 3 sets · 2 moves")).toBeVisible();
  const goblet = page.getByRole("table", { name: "Goblet squat" });
  await expect(goblet.getByRole("columnheader")).toHaveText(["Set", /kg/, "Reps"]);
  await expect(goblet.getByRole("row").nth(2)).toHaveText(/2\s*18\.5\s*8/);
  await expect(page.getByRole("table", { name: "Push-up" })).toBeVisible();

  await tab(page, "Up next").click();
  await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
});

test("signed out, Progress says so and offers sign-in, never a bare 0", async ({ page }) => {
  await mockServer(page, "signed-out");
  await page.goto("/");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("Signed out. Sign in to load your history.");
  await expect(page.getByText(/\b0 sessions/)).toHaveCount(0);
  await historyLine(page).getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
});

test("a 401 from the history read shows signed out on Progress, and signing in reads the history again", async ({ page }) => {
  await mockServer(page, "signed-in");
  await fakePasskey(page);
  let signedIn = false;
  await page.route("**/api/auth/login/verify", (route) => {
    signedIn = true;
    return route.fulfill({ json: { credentialId: "synthetic" } });
  });
  const rows = ROWS();
  await page.route(
    (url) => url.pathname === "/api/sessions",
    (route) => (signedIn ? route.fulfill({ json: { sessions: rows, next: null } }) : route.fulfill({ status: 401, json: { error: "not signed in" } })),
  );
  await spreadsheet(page, rows);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("Signed out. Sign in to load your history.");

  await historyLine(page).getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(progressHeading(page)).toBeVisible();
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
});

test("a failed history read says so with a Retry button, and Retry loads it", async ({ page }) => {
  await mockServer(page, "signed-in");
  let failing = true;
  let failed = 0;
  const rows = ROWS();
  await page.route(
    (url) => url.pathname === "/api/sessions",
    (route) => (failing ? (failed++, route.fulfill({ status: 500, json: { error: "internal error" } })) : route.fulfill({ json: { sessions: rows, next: null } })),
  );
  await spreadsheet(page, rows);
  await page.goto("/");
  await openProgress(page);
  // The read on open and the one Progress starts have both failed, so nothing reads again until Retry.
  await expect.poll(() => failed).toBe(2);
  await expect(historyLine(page).getByRole("status")).toHaveText("Couldn’t load your history.");
  const retry = historyLine(page).getByRole("button", { name: "Retry" });
  const box = await retry.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);

  failing = false;
  await retry.click();
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
  await expect(retry).toHaveCount(0);
  // The button leaves once it is pressed, and focus stays on the line that says how the retry went.
  await expect(historyLine(page).getByRole("status")).toBeFocused();
});

test("spreadsheet history that cannot load is said apart: the app's history loads and a workout still uploads, the last copy stays, and Retry loads it", async ({
  page,
}) => {
  await mockServer(page, "signed-in");
  const rows = ROWS();
  const server = await serverSessions(page, rows);
  let answered = 0;
  page.on("response", (r) => void (new URL(r.url()).pathname === "/api/sessions/spreadsheet" && answered++));
  await page.goto("/");
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
  // The app reads the spreadsheet when it opens signed in, for start weights, and again when Progress opens: the first can
  // show it loaded before the second is asked, so both answer before the server starts failing.
  await expect.poll(() => answered).toBe(2);

  let failing = true;
  await page.route(
    (url) => url.pathname === "/api/sessions/spreadsheet",
    (route) => (failing ? route.fulfill({ status: 500, json: { error: "internal error" } }) : route.fallback()),
  );
  await tab(page, "Today").click();
  await openWorkout(page);
  await finishEarly(page);
  await expect.poll(() => server.posts.length).toBe(1);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await openProgress(page);
  await expect.poll(() => answered).toBe(3);
  // The copy read last time stays, and only the spreadsheet part says it could not load.
  await expect(historyLine(page).getByRole("status")).toHaveText("5 sessions · 3 from your spreadsheet. Spreadsheet history couldn’t load.");
  await expect(page.locator(".history-row").filter({ hasText: "Spreadsheet" })).toHaveCount(3);

  failing = false;
  await historyLine(page).getByRole("button", { name: "Retry" }).click();
  await expect(historyLine(page).getByRole("status")).toHaveText("5 sessions · 3 from your spreadsheet");
});

test("a spreadsheet read still out holds up nothing: a workout finished meanwhile uploads before it answers", async ({ page }) => {
  await mockServer(page, "signed-in");
  const server = await serverSessions(page, ROWS());
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(
    (url) => url.pathname === "/api/sessions/spreadsheet",
    async (route) => {
      asked++;
      await held;
      await route.fallback();
    },
  );
  await page.goto("/");
  await openProgress(page);
  // One read when the app opens signed in, for start weights, and one when Progress opens: both held.
  await expect.poll(() => asked).toBe(2);
  await tab(page, "Today").click();
  await openWorkout(page);
  await finishEarly(page);
  await expect.poll(() => server.posts.length).toBe(1);
  release();
  await page.getByRole("button", { name: "Back to this week" }).click();
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("5 sessions · 3 from your spreadsheet");
});

test("a spreadsheet copy that cannot be stored on this device is said, with Retry", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, ROWS());
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (key === "spreadsheet") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
  await page.goto("/");
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("4 sessions · 3 from your spreadsheet. Spreadsheet history couldn’t be saved on this device.");
  await expect(historyLine(page).getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.locator(".history-row").filter({ hasText: "Spreadsheet" })).toHaveCount(3);
});

test("spreadsheet history read once is stored: after a reload with its endpoint failing, Progress still lists it", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, ROWS());
  await page.goto("/");
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
  await page.route(
    (url) => url.pathname === "/api/sessions/spreadsheet",
    (route) => route.fulfill({ status: 500, json: { error: "internal error" } }),
  );
  await page.reload();
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("4 sessions · 3 from your spreadsheet. Spreadsheet history couldn’t load.");
  await expect(page.locator(".history-row").filter({ hasText: "Spreadsheet" })).toHaveCount(3);
});

test("Progress opened first while offline reads the spreadsheet history once the device is back online", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  const server = await serverSessions(page, ROWS());
  await page.goto("/");
  await expect.poll(() => server.reads.length).toBe(1);
  await context.setOffline(true);
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("Offline. Showing what’s on this device.");
  await context.setOffline(false);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
});

test("offline, Progress says it shows what is on this device", async ({ page, context }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, ROWS());
  await page.goto("/");
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
  await tab(page, "Today").click();
  await context.setOffline(true);
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText("Offline. Showing what’s on this device.");
  await expect(page.locator(".history-row")).toHaveCount(4);
  await context.setOffline(false);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
});

test("Progress whose code cannot load says so under its title, and opens on the next visit once it can", async ({ page }) => {
  await mockServer(page, "signed-in");
  await serverSessions(page, ROWS());
  let blocked = true;
  await page.route(
    (url) => url.pathname.endsWith("/history-screens.ts"),
    (route) => (blocked ? route.abort("internetdisconnected") : route.fallback()),
  );
  await page.goto("/");
  await openProgress(page);
  await expect(page.getByRole("status")).toHaveText("Progress could not load. Go back and open it again.");
  await expect(progressHeading(page)).toBeFocused();
  blocked = false;
  await tab(page, "Today").click();
  await openProgress(page);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);
});

test("the history is read on open, on Progress, on coming back, on focus and on a new service worker, and a wake right after a clean read is skipped", async ({
  page,
}) => {
  await mockServer(page, "signed-in");
  const server = await serverSessions(page, ROWS());
  // Exactly n reads: n arrive, and none follows while the runs settle.
  const reads = async (n: number) => {
    await expect.poll(() => server.reads.length).toBe(n);
    await page.waitForTimeout(300);
    expect(server.reads).toHaveLength(n);
  };
  await page.goto("/");
  await reads(1);

  await openProgress(page);
  await reads(2);
  await expect(historyLine(page).getByRole("status")).toHaveText(LOADED);

  // Within 10 s of a clean read, focus, coming back into view and a page restored from the back-forward cache read nothing.
  // A new service worker always reads, so it marks that the wakes before it were skipped.
  const controllerChange = () => page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
  await page.evaluate(() => {
    window.dispatchEvent(new FocusEvent("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await controllerChange();
  await reads(3);

  for (const [n, wake] of [
    [4, () => page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))],
    [5, () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))],
    [6, () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })))],
  ] as const) {
    await page.clock.setFixedTime(WEDNESDAY.getTime() + n * 11_000);
    await wake();
    await reads(n);
  }
  // A page shown on a normal load is not a restore, and reads nothing more.
  await page.clock.setFixedTime(WEDNESDAY.getTime() + 100_000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })));
  await controllerChange();
  await reads(7);
});

const REASON = "Three sessions held for four weeks.\nTime to add a day of rest between them.";

test("the trainer review shows the plan's reason once, with its proposal and acceptance as one line", async ({ page }) => {
  const revision = (id: string, status: string, createdAt: string, current: boolean) => ({
    id: `00000000-0000-4000-8000-00000000000${id}`,
    author: "trainer",
    status,
    reason: REASON,
    effectiveWeek: "2026-01-11",
    createdAt,
    basedOn: status === "active" ? "00000000-0000-4000-8000-000000000001" : null,
    current,
  });
  await mockServer(page, "signed-in", undefined, {
    revisions: [revision("2", "active", "2026-01-06T12:00:00.000Z", true), revision("1", "proposed", "2026-01-04T12:00:00.000Z", false)],
    weekNotes: [
      { id: "00000000-0000-4000-8000-000000000003", author: "trainer", weekStart: "2026-01-04", body: "Good start to the week.", createdAt: "2026-01-07T09:00:00.000Z" },
    ],
    checkins: [],
  });
  await page.goto("/");
  await openProgress(page);
  const review = page.getByRole("region", { name: "Trainer review" });
  await expect(review.getByText("Good start to the week.")).toBeVisible();
  await expect(review.getByText(/Three sessions held for four weeks/)).toHaveCount(1);
  await expect(review.getByRole("heading", { level: 3, name: "Current plan" })).toBeVisible();
  await expect(review.getByRole("listitem")).toHaveText([
    /Week of Jan 4 · Trainer\s*Jan 7\s*Good start to the week\./,
    /^Proposed Jan 4 · Trainer · accepted, active from Jan 11\s*Jan 6$/,
  ]);
});

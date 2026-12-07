// At 320 × 640, on Progress, a past session, adding a past session and its confirm step, the preview, sign-in, setup, the menu, the workout mid-session and all sets logged,
// and the finished screen:
// nothing scrolls sideways, every visible control is a 44 × 44 px target, and nothing shifts once the screen is on view.
import { expect, test, type Page } from "@playwright/test";
import {
  CHECKINS,
  GYM_DAY,
  gymPlan,
  HISTORY_SESSIONS,
  importBackup,
  logPrefilled,
  mockServer,
  mockupHistory,
  addPastSet,
  openPastSession,
  openPreview,
  openProgress,
  openWeek,
  openWorkout,
  PREVIEW_DAY,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  progressBody,
  reviewPastSession,
  trainerFeed,
  type SessionJson,
} from "./helpers.ts";
import { serverSessions, sheetSession, syncedSession } from "./server-history.ts";

/** Spreadsheet sessions with long move names around Monday's A from the app, as GET /api/sessions sends them. */
const SHEET_ROWS = () => [
  sheetSession(
    1,
    "2025-12-15",
    "A",
    [
      null,
      "Single-arm dumbbell Romanian deadlift",
      [
        ["16", 10],
        ["18.5", 8],
      ],
    ],
    [null, "Push-up", [["1", 15]]],
  ),
  sheetSession(2, "2025-12-17", null, ["dumbbell-row", "Dumbbell row", [["22.50", 10]]]),
  syncedSession(3, "2026-01-05", "A", ["smith-squat", 80, 8, 2], ["chest-supported-row", 60, 10, 2], ["bench-press", 60, 8, 2]),
];

const REASON = "Add a third training day.\nKeep Thursday optional.";
/** The trainer's proposal and its acceptance, with the same reason. */
const acceptedReview = {
  revisions: [
    {
      id: "00000000-0000-4000-8000-000000000012",
      author: "trainer",
      status: "active",
      reason: REASON,
      effectiveWeek: "2026-01-11",
      createdAt: "2026-01-06T12:00:00.000Z",
      basedOn: "00000000-0000-4000-8000-000000000011",
      current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000011",
      author: "trainer",
      status: "proposed",
      reason: REASON,
      effectiveWeek: "2026-01-11",
      createdAt: "2026-01-04T12:00:00.000Z",
      basedOn: null,
      current: false,
    },
  ],
  weekNotes: [],
  checkins: [],
};

/** The workout on three straight moves with a set logged, and a "more" sheet open on `move`, at `action` if given. */
const gymSheet = async (page: Page, move: string, action?: string) => {
  if (!page.url().startsWith("http")) {
    await page.clock.setFixedTime(GYM_DAY);
    await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
    await page.goto("/");
    await expect(page.getByText("Goblet squat").first()).toBeVisible();
    await openWorkout(page);
    await logPrefilled(page);
  }
  await page.getByRole("button", { name: `More for ${move}` }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  if (action) await page.getByRole("button", { name: action }).click();
};

/** Signed in on the gym plan, with a Monday A the squat missed on the server, on the add-past-session form. */
const pastSession = async (page: Page) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
  await serverSessions(page, [syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 7, 2])]);
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openProgress(page);
  await openPastSession(page);
};

const screens: Record<string, (page: Page) => Promise<void>> = {
  // Every field in error, and two moves' sets with their remove buttons in the tables.
  "add a past session": async (page) => {
    await pastSession(page);
    await addPastSet(page, "Goblet squat", 24, 6, 2);
    await addPastSet(page, "Dumbbell row", 22.5, 10, 1);
    await page.getByRole("button", { name: "Add set" }).click();
    await weightInputClear(page);
    await page.getByRole("button", { name: "Add set" }).click();
    await page.getByRole("button", { name: "Review and save" }).click();
    await expect(page.getByText("Pick the date of the session.")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
  },
  "past session confirm step": async (page) => {
    await pastSession(page);
    await reviewPastSession(page, "2026-01-02", "C", ["Goblet squat", 24, 6, 2], ["Push-up", 10, 12, 3]);
    await expect(page.getByText("From these sets, next targets change:")).toBeVisible();
  },
  progress: async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByRole("region", { name: "Trainer review" }).getByRole("listitem")).toHaveCount(3);
    await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
  },
  // A year-old date and two-digit set counts are the widest a row gets: every part of it stays on one line.
  "progress-long-rows": async (page) => {
    const sets = Array.from({ length: 6 }, () => ({ weight: 60, reps: 8, rir: 2 }));
    const long = Array.from({ length: 10 }, (_, i): SessionJson => ({
      date: `2025-12-${String(10 + 2 * i)}`,
      letter: (["A", "B", "C"] as const)[i % 3]!,
      tags: [],
      exercises: ["smith-squat", "chest-supported-row", "bench-press"].map((exerciseId) => ({ exerciseId, sets })),
    }));
    await openWeek(page, PROGRESS_DAY, long);
    await openProgress(page);
    const rows = page.getByRole("region", { name: "Sessions", exact: true }).getByRole("button", { name: /, 18 sets$/ });
    await expect(rows).toHaveCount(10);
    const wrapped = await rows.evaluateAll((buttons) =>
      buttons.flatMap((b) =>
        [...b.querySelectorAll<HTMLElement>(":scope > span")].filter((s) => s.offsetHeight >= 1.6 * parseFloat(getComputedStyle(s).fontSize)).map((s) => s.textContent),
      ),
    );
    expect(wrapped).toEqual([]);
  },
  "progress-empty": async (page) => {
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
  },
  "progress-spreadsheet": async (page) => {
    await mockServer(page, "signed-in", undefined, acceptedReview);
    await serverSessions(page, SHEET_ROWS());
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await expect(page.locator(".history-line").getByRole("status")).toHaveText("3 sessions · 2 from your spreadsheet");
    await expect(page.getByText(/^Proposed Jan 4 · Trainer · accepted/)).toBeVisible();
  },
  "progress-history-failed": async (page) => {
    await mockServer(page, "signed-in");
    await page.route(
      (url) => url.pathname === "/api/sessions",
      (route) => route.fulfill({ status: 500, json: { error: "internal error" } }),
    );
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  },
  "progress-signed-out": async (page) => {
    await mockServer(page, "signed-out");
    await openWeek(page, PROGRESS_DAY);
    await page.getByRole("button", { name: "Continue on this device" }).click();
    await openProgress(page);
    await expect(page.locator(".history-line").getByRole("button", { name: "Sign in" })).toBeVisible();
  },
  "session-detail-spreadsheet": async (page) => {
    await mockServer(page, "signed-in");
    await serverSessions(page, SHEET_ROWS());
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await page.getByRole("button", { name: "Dec 15, 2025, Session A, Spreadsheet, 3 sets" }).click();
    await expect(page.getByRole("table")).toHaveCount(2);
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
  },
  "preview-not-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session C, Open");
    await page.getByRole("button", { name: "Smith squat cues" }).click();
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
    await expect(page.getByRole("alert")).toBeVisible();
  },
  menu: async (page) => {
    await mockServer(page, "signed-in");
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "Sign out" })).toBeVisible();
  },
  "menu-workout": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await logPrefilled(page);
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("button", { name: "Finish early" }).click();
    await expect(page.getByRole("button", { name: /^Tap again to save/ })).toBeVisible();
  },
  "all-logged": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await expect(page.getByRole("heading", { level: 1, name: "All sets logged" })).toBeVisible();
  },
  "cue detail sheet": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    await page.locator(".set-card .ex-name").click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  "workout more sheet": (page) => gymSheet(page, "Goblet squat"),
  "workout edit last set": (page) => gymSheet(page, "Goblet squat", "Edit last set"),
  "workout swap picker": (page) => gymSheet(page, "Push-up", "Swap for another move"),
  "workout reorder": (page) => gymSheet(page, "Push-up", "Reorder moves"),
  "workout with a move skipped and one swapped": async (page) => {
    await gymSheet(page, "Push-up", "Skip Push-up");
    await gymSheet(page, "Dumbbell row", "Swap for another move");
    await page.getByRole("button", { name: /^Inverted row/ }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.getByRole("region", { name: "This session" }).scrollIntoViewIfNeeded();
  },
  "mid-session": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 3; i++) await logPrefilled(page);
    await expect(page.locator('.pill[data-state="here"]')).toBeVisible();
  },
  finished: async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await page.getByRole("button", { name: "Finish session" }).click();
    await expect(page.getByText(/^Next time/).first()).toBeVisible();
  },
};

/** Empties the weight field, so Add set says what to pick. */
const weightInputClear = (page: Page) => page.getByLabel("Weight", { exact: true }).fill("");

type Shift = { at: number; value: number };

/** Layout shifts with no input in the 500 ms before them, as CLS counts them, from the start of the page. */
const recordShifts = (page: Page) =>
  page.addInitScript(() => {
    const record: Shift[] = [];
    (window as unknown as { shifts: Shift[] }).shifts = record;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!entry.hadRecentInput) record.push({ at: Math.round(entry.startTime), value: entry.value });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

const shiftsSince = (page: Page, since: number) => page.evaluate((since) => (window as unknown as { shifts: Shift[] }).shifts.filter((s) => s.at >= since), since);

const twoFrames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

for (const [name, reach] of Object.entries(screens)) {
  test(`at 320 × 640, ${name}: no sideways scroll, 44 px controls, no layout shift once on view`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await recordShifts(page);
    await reach(page);
    // The frame that swaps the screen in is its arrival, not a shift on it: count from the frame after.
    await twoFrames(page);
    const since = await page.evaluate(() => performance.now());
    // Nothing signals that nothing more will move, so the screen gets a quiet second past the last request.
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1_000);
    await twoFrames(page);

    const scroll = await page.evaluate(() => ({ width: document.scrollingElement!.scrollWidth, client: document.scrollingElement!.clientWidth }));
    expect(scroll.width).toBeLessThanOrEqual(scroll.client);
    // An open dialog scrolls on its own.
    const dialog = await page.evaluate(() => {
      const open = document.querySelector("dialog[open]");
      return open ? { width: open.scrollWidth, client: open.clientWidth } : null;
    });
    if (dialog) expect(dialog.width).toBeLessThanOrEqual(dialog.client);

    // A component's own hidden form input is aria-hidden and out of the tab order: the control is the element beside it.
    const controls = page.locator("button:visible, input:visible, a:visible, label:visible:has(> input[type=radio])").and(page.locator(':not([aria-hidden="true"])'));
    expect(await controls.count()).toBeGreaterThan(0);
    const small: string[] = [];
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      if (!box || box.width < 44 || box.height < 44) small.push(`${await control.evaluate((el) => el.outerHTML.slice(0, 80))} ${box?.width}×${box?.height}`);
    }
    expect(small).toEqual([]);

    expect(await shiftsSince(page, since)).toEqual([]);
  });
}

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECKINS,
  finishEarly,
  GYM_DAY,
  gymPlan,
  HISTORY_SESSIONS,
  importBackup,
  logPrefilled,
  mockServer,
  mockupHistory,
  openPreview,
  openProgress,
  openWeek,
  openPastSession,
  openWorkout,
  PREVIEW_DAY,
  planApprovalFeed,
  PREVIEW_SESSIONS,
  PROGRESS_DAY,
  PROGRESS_SESSIONS,
  progressBody,
  reviewPastSession,
  addPastSet,
  sessionOn,
  syncLine,
  tab,
  trainerFeed,
  trainerNote,
} from "./helpers.ts";
import { serverSessions, sheetSession, syncedSession } from "./server-history.ts";

/** Where the raw axe results go. Outside the repo by default. */
const OUT = process.env.AXE_OUT ?? join(process.env.HOME ?? ".", "code/bend-loops-notes/proof/axe");

// Session A is next on Sunday 2026-01-04 with nothing logged, so both notes match.
const NOTES = trainerFeed(
  trainerNote("a", "2026-01-03", "Slow the squat down.\nThree seconds on the way down."),
  trainerNote("week", "2026-01-02", "Two sessions this week is plenty.", { kind: "week", letter: null, weekStart: "2026-01-04" }),
);

const menu = (page: Page) => page.getByRole("dialog", { name: "Menu" });
const review = (page: Page) => page.getByRole("region", { name: "Trainer review" });
const historyLine = (page: Page) => page.locator(".history-line").getByRole("status");

/** Spreadsheet sessions before Monday's A from the app, as GET /api/sessions sends them. */
const SHEET_ROWS = () => [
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
];

const ACCEPTED_REASON = "Add a third training day.\nKeep Thursday optional.";
/** The trainer's proposal and its acceptance, with the same reason, then a week note. */
const acceptedReview = () => ({
  revisions: [
    {
      id: "00000000-0000-4000-8000-000000000012",
      author: "trainer",
      status: "active",
      reason: ACCEPTED_REASON,
      effectiveWeek: "2026-01-11",
      createdAt: "2026-01-06T12:00:00.000Z",
      basedOn: "00000000-0000-4000-8000-000000000011",
      current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000011",
      author: "trainer",
      status: "proposed",
      reason: ACCEPTED_REASON,
      effectiveWeek: "2026-01-11",
      createdAt: "2026-01-04T12:00:00.000Z",
      basedOn: null,
      current: false,
    },
  ],
  weekNotes: [
    { id: "00000000-0000-4000-8000-000000000013", author: "trainer", weekStart: "2026-01-04", body: "Good start to the week.", createdAt: "2026-01-07T09:00:00.000Z" },
  ],
  checkins: [],
});

/** The workout on three straight moves, with one set of the first logged: the rest can still reorder, skip and swap. */
const gymWorkout = async (page: Page) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openWorkout(page);
  await logPrefilled(page);
};

const openMore = async (page: Page, move: string, action?: string) => {
  await page.getByRole("button", { name: `More for ${move}` }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  if (action) await page.getByRole("button", { name: action }).click();
};

/** Signed in on the gym plan with Monday's A on the server, on the add-past-session form. */
const pastSession = async (page: Page, rows = [syncedSession(1, "2026-01-05", "A", ["goblet-squat", 24, 7, 2], ["push-up", 10, 9, 2])]) => {
  await page.clock.setFixedTime(GYM_DAY);
  await mockServer(page, "signed-in", { ...trainerFeed(), activePlan: gymPlan() });
  await serverSessions(page, rows);
  await page.goto("/");
  await expect(page.getByText("Goblet squat").first()).toBeVisible();
  await openProgress(page);
  await openPastSession(page);
};

const states: Record<string, (page: Page) => Promise<void>> = {
  "past-session-form": pastSession,
  "past-session-errors": async (page) => {
    await pastSession(page);
    await page.getByRole("button", { name: "Add set" }).click();
    await page.getByRole("button", { name: "Review and save" }).click();
    await expect(page.getByText("Add at least one set.")).toBeVisible();
    await expect(page.getByText("Pick a weight to add this set.")).toBeVisible();
  },
  "past-session-sets": async (page) => {
    await pastSession(page);
    await page.getByRole("switch", { name: "Rough night" }).click();
    await addPastSet(page, "Goblet squat", 24, 8, 2);
    await addPastSet(page, "Goblet squat", 24, 7, 1);
    await addPastSet(page, "Split squat", 16, 10, 3);
  },
  "past-session-confirm-today": async (page) => {
    await pastSession(page);
    await reviewPastSession(page, "2026-01-07", "B", ["Goblet squat", 24, 9, 2], ["Push-up", 10, 10, 2]);
    await expect(page.getByText(/^This counts as today’s session/)).toBeVisible();
  },
  "past-session-confirm-backfill": async (page) => {
    await pastSession(page);
    await reviewPastSession(page, "2026-01-02", "C", ["Goblet squat", 24, 6, 2]);
    await expect(page.getByText("From these sets, next targets change:")).toBeVisible();
  },
  "past-session-duplicate": async (page) => {
    await pastSession(page);
    await reviewPastSession(page, "2026-01-05", "A", ["Goblet squat", 24, 7, 2], ["Push-up", 10, 9, 2]);
    await expect(page.getByRole("alert")).toBeVisible();
  },
  "past-session-saved": async (page) => {
    await pastSession(page);
    await reviewPastSession(page, "2026-01-06", "B", ["Dumbbell row", 20, 10, 2]);
    await page.getByRole("button", { name: "Save session" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Session added." })).toBeVisible();
  },
  fresh: async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await expect(page.getByText("pick a starting weight")).toBeVisible();
  },
  "mid-session-tooltip-open": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 3; i++) await logPrefilled(page);
    await page.getByRole("button", { name: /More about the .* cue/ }).click();
    await expect(page.getByRole("tooltip")).toBeVisible();
  },
  "workout-resting": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 3; i++) await logPrefilled(page);
    await expect(page.locator('[data-timer="rest"]')).toHaveAttribute("data-state", "run");
  },
  "workout-all-logged": async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await expect(page.getByRole("button", { name: "Finish session" })).toBeVisible();
  },
  "loop-playing": async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await openWorkout(page);
    await expect(page.locator(".loop canvas")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause squat loop" })).toBeVisible();
  },
  "loop-step-through": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await expect(page.locator(".loop canvas")).toBeVisible();
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByRole("group", { name: "Squat movement loop" }).getByRole("status")).toHaveText(/ of /);
  },
  "workout-cues-open": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await page.getByRole("button", { name: "Cues", exact: true }).click();
    await expect(page.getByRole("heading", { level: 3, name: "Common mistake" })).toBeVisible();
  },
  "cue-detail-open": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await page.getByRole("heading", { level: 2 }).getByRole("button", { name: "Squat", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Smith squat" })).toBeVisible();
  },
  "workout-more-open": async (page) => {
    await gymWorkout(page);
    await openMore(page, "Goblet squat");
    await expect(page.getByRole("button", { name: /^Edit last set/ })).toBeVisible();
  },
  "workout-edit-last-set-open": async (page) => {
    await gymWorkout(page);
    await openMore(page, "Goblet squat", "Edit last set");
    await expect(page.getByRole("button", { name: "Save set" })).toBeVisible();
  },
  "workout-swap-open": async (page) => {
    await gymWorkout(page);
    await openMore(page, "Push-up", "Swap for another move");
    await expect(page.getByRole("list", { name: "Moves to swap in" })).toBeVisible();
  },
  "workout-reorder-open": async (page) => {
    await gymWorkout(page);
    await openMore(page, "Push-up", "Reorder moves");
    await page.getByRole("button", { name: "Move Push-up down" }).click();
    await expect(page.getByRole("status").filter({ hasText: "moved" })).toBeVisible();
  },
  "workout-skipped-and-swapped": async (page) => {
    await gymWorkout(page);
    await openMore(page, "Push-up", "Skip Push-up");
    await openMore(page, "Dumbbell row", "Swap for another move");
    await page.getByRole("button", { name: /^Inverted row/ }).click();
    // The day list's label; the status line also says it, for a screen reader.
    await expect(page.getByRole("region", { name: "This session" }).getByText("in place of Dumbbell row")).toBeVisible();
    await expect(page.getByRole("dialog")).toBeHidden();
  },
  "week-empty": (page) => openWeek(page, "2026-01-04"),
  "week-midweek-nudge": async (page) => {
    await openWeek(page, "2026-01-07", [sessionOn("2026-01-01", "A")]);
    await expect(page.getByRole("status").filter({ hasText: "Every training day left" })).toBeVisible();
  },
  "week-friday-rest": async (page) => {
    await openWeek(page, "2026-01-09", [sessionOn("2026-01-05", "A")]);
    await expect(page.locator('.slot[data-state="missed"]')).toBeVisible();
    await expect(page.locator('.slot[data-state="optional"]')).toBeVisible();
  },
  "sign-in": async (page) => {
    await mockServer(page, "signed-out");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  },
  "setup-error": async (page) => {
    await mockServer(page, "unregistered");
    await page.route("**/api/auth/register/options", (route) => route.fulfill({ status: 403, json: { error: "wrong setup token" } }));
    await page.goto("/");
    await page.getByLabel("Setup token").fill("synthetic-setup-token-0123");
    await page.getByRole("button", { name: "Set up passkey" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
  },
  setup: async (page) => {
    await mockServer(page, "unregistered");
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Set up your passkey" })).toBeVisible();
  },
  "sign-in-busy": async (page) => {
    await mockServer(page, "signed-out");
    await page.route("**/api/auth/login/options", () => {});
    await page.goto("/");
    await page.getByRole("button", { name: "Sign in with passkey" }).click();
    await expect(page.getByRole("button", { name: "Waiting for passkey…" })).toBeDisabled();
  },
  "menu-local": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(menu(page).getByRole("button", { name: "Close" })).toBeVisible();
  },
  "menu-signed-in": async (page) => {
    await mockServer(page, "signed-in");
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(menu(page).getByRole("button", { name: "Sign out" })).toBeVisible();
  },
  "menu-signed-out": async (page) => {
    await mockServer(page, "signed-out");
    await page.goto("/");
    await page.getByRole("button", { name: "Continue on this device" }).click();
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(menu(page).getByRole("button", { name: "Sign in" })).toBeVisible();
  },
  "menu-finish-early-confirm": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await logPrefilled(page);
    await page.getByRole("button", { name: "Menu" }).click();
    await menu(page).getByRole("button", { name: "Finish early" }).click();
    await expect(menu(page).getByRole("button", { name: "Tap again to save 1 set and finish" })).toBeVisible();
  },
  "menu-imported": async (page) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByTestId("import-file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(mockupHistory())) });
    await expect(menu(page).getByRole("status")).toHaveText(/^Imported/);
  },
  "preview-refused": async (page) => {
    // Every tile done, then the clock moves back past a session: the engine refuses, and a tile's preview says why.
    await openWeek(page, "2026-01-08", [sessionOn("2026-01-04", "A"), sessionOn("2026-01-05", "B"), sessionOn("2026-01-06", "C"), sessionOn("2026-01-08", "A")]);
    await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await openPreview(page, "Session A, Done · Sun 4");
    await expect(page.getByRole("alert")).toBeVisible();
  },
  "progress-signed-out": async (page) => {
    await mockServer(page, "signed-out", undefined, progressBody());
    await openWeek(page, PROGRESS_DAY);
    await page.getByRole("button", { name: "Continue on this device" }).click();
    await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: "2026-01-07T10:00:00.000Z", sessions: PROGRESS_SESSIONS });
    await openProgress(page);
    await expect(review(page).getByRole("status")).toHaveText("Sign in to see your trainer’s review.");
  },
  "progress-local": async (page) => {
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(review(page).getByRole("status")).toHaveText("Your trainer’s review shows here when you’re signed in and online.");
  },
  "progress-later-lift": async (page) => {
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await page.locator(".lift", { hasText: "Bench press" }).click();
    await expect(page.getByText("Dec 29 · same as last time")).toBeVisible();
  },
  "week-with-notes": async (page) => {
    await mockServer(page, "signed-in", NOTES);
    await openWeek(page, "2026-01-04");
    await expect(page.locator(".notes li")).toHaveCount(2);
  },
  "week-plan-change": async (page) => {
    await mockServer(page, "signed-in", planApprovalFeed());
    await openWeek(page, "2026-01-04");
    await expect(page.getByRole("button", { name: "Reject plan change" })).toBeVisible();
  },
  "week-plan-change-failed": async (page) => {
    await mockServer(page, "signed-in", planApprovalFeed());
    await page.route("**/api/trainer/answers", (route) => route.fulfill({ status: 500, json: { error: "synthetic" } }));
    await openWeek(page, "2026-01-04");
    await page.getByRole("button", { name: "Accept plan change" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
  },
  "week-plan-change-accepted": async (page) => {
    await mockServer(page, "signed-in", planApprovalFeed());
    await page.route("**/api/trainer/answers", (route) =>
      route.fulfill({
        json: { id: "6f1c2a9e-0000-4000-8000-0000000000c1", questionId: route.request().postDataJSON().questionId, createdAt: "2026-01-04T12:00:01.000Z" },
      }),
    );
    await openWeek(page, "2026-01-04");
    await page.getByRole("button", { name: "Accept plan change" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Accepted." })).toBeVisible();
  },
  "workout-with-notes": async (page) => {
    await mockServer(page, "signed-in", NOTES);
    await openWeek(page, "2026-01-04");
    await expect(page.locator(".notes li")).toHaveCount(2);
    await openWorkout(page);
    await expect(page.locator(".notes li")).toHaveCount(2);
  },
  "preview-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    await expect(page.getByRole("button", { name: "Start this workout" })).toBeVisible();
  },
  "preview-cues-open-with-notes": async (page) => {
    await mockServer(page, "signed-in", trainerFeed(trainerNote("b", "2026-01-06", "Pause the row at the ribs.", { letter: "B" })));
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session B, Next");
    await page.getByRole("button", { name: "Cues" }).first().click();
    await expect(page.getByRole("heading", { level: 3, name: "Common mistake" })).toBeVisible();
    await expect(page.locator(".notes li")).toHaveCount(1);
  },
  "preview-not-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await openPreview(page, "Session C, Open");
    await expect(page.getByText("Only the next session in the rotation can start.")).toBeVisible();
  },
  "preview-null-weight-anyway": async (page) => {
    await openWeek(page, "2026-01-09");
    await openPreview(page, "Session A, Missed");
    await expect(page.getByText("Pick a starting weight").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Start this workout anyway" })).toBeVisible();
  },
  "progress-empty": async (page) => {
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
  },
  "progress-loading": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route("**/api/progress", () => {});
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(review(page).getByRole("status")).toHaveText("Loading your trainer’s review…");
  },
  "progress-failed": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route("**/api/progress", (route) => route.fulfill({ status: 500, json: { error: "internal error" } }));
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(review(page).getByRole("status")).toHaveText(/^The review could not load\./);
  },
  "progress-full": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody({ checkins: CHECKINS }));
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await expect(page.getByRole("region", { name: "Sleep" })).toBeVisible();
  },
  "progress-sessions-all": async (page) => {
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Show all 14 sessions" }).click();
    await expect(page.getByRole("region", { name: "Sessions", exact: true }).getByRole("listitem")).toHaveCount(14);
  },
  "week-up-next-off": async (page) => {
    // Every tile done, then the clock moves back past a session: the engine refuses and Up next has nothing to open.
    await openWeek(page, "2026-01-08", [sessionOn("2026-01-04", "A"), sessionOn("2026-01-05", "B"), sessionOn("2026-01-06", "C"), sessionOn("2026-01-08", "A")]);
    await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(tab(page, "Up next")).toBeDisabled();
  },
  "preview-via-up-next": async (page) => {
    await openWeek(page, PREVIEW_DAY, PREVIEW_SESSIONS);
    await tab(page, "Up next").click();
    await expect(tab(page, "Up next")).toHaveAttribute("aria-current", "page");
  },
  "progress-via-history": async (page) => {
    await openWeek(page, PROGRESS_DAY, PROGRESS_SESSIONS);
    await tab(page, "History").click();
    await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeFocused();
  },
  "session-detail": async (page) => {
    await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Jan 5, Session A, 8 sets" }).click();
    await expect(page.getByRole("table")).toHaveCount(3);
  },
  "progress-spreadsheet": async (page) => {
    await mockServer(page, "signed-in", undefined, acceptedReview());
    await serverSessions(page, SHEET_ROWS());
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await expect(historyLine(page)).toHaveText("3 sessions · 2 from your spreadsheet");
    await expect(review(page).getByText(/^Proposed Jan 4 · Trainer · accepted/)).toBeVisible();
  },
  "progress-history-failed": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route(
      (url) => url.pathname === "/api/sessions",
      (route) => route.fulfill({ status: 500, json: { error: "internal error" } }),
    );
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await expect(historyLine(page)).toHaveText("Couldn’t load your history.");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  },
  "progress-history-loading": async (page) => {
    await mockServer(page, "signed-in", undefined, progressBody());
    await page.route(
      (url) => url.pathname === "/api/sessions",
      () => {},
    );
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await expect(historyLine(page)).toHaveText("Loading your history…");
  },
  "session-detail-spreadsheet": async (page) => {
    await mockServer(page, "signed-in");
    await serverSessions(page, SHEET_ROWS());
    await openWeek(page, PROGRESS_DAY);
    await openProgress(page);
    await page.getByRole("button", { name: "Dec 15, 2025, Session A, Spreadsheet, 3 sets" }).click();
    await expect(page.getByRole("table")).toHaveCount(2);
  },
  "session-detail-rough-night": async (page) => {
    await openWeek(page, PREVIEW_DAY, HISTORY_SESSIONS);
    await openProgress(page);
    await page.getByRole("button", { name: "Jan 5, Session B, 1 set" }).click();
    await expect(page.getByText(/ · rough night$/)).toBeVisible();
  },
  "finished-synced": async (page) => {
    await mockServer(page, "signed-in");
    await page.goto("/");
    await openWorkout(page);
    await finishEarly(page);
    await expect(syncLine(page)).toHaveText("Synced");
  },
  "finished-saved-on-device": async (page) => {
    await page.goto("/");
    await openWorkout(page);
    await finishEarly(page);
    await expect(syncLine(page)).toHaveText("Saved on this device");
  },
  finished: async (page) => {
    await page.goto("/");
    await importBackup(page, mockupHistory());
    await openWorkout(page);
    for (let i = 0; i < 9; i++) await logPrefilled(page);
    await page.getByRole("button", { name: "Finish session" }).click();
    await expect(page.getByRole("heading", { name: /saved/ })).toBeVisible();
  },
};

for (const [state, reach] of Object.entries(states)) {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    for (const colorScheme of ["dark", "light"] as const) {
      const name = `${state}-${viewport.width}x${viewport.height}-${colorScheme}`;
      test(`axe: no violations of any impact, ${name}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await reach(page);
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, `${name}.json`), JSON.stringify(results, null, 2));
        expect(results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      });
    }
  }
}

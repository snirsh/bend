import { test, expect } from "@playwright/test";
import { mockServer, tab, weekHeading, planApprovalFeed, PLAN_QUESTION_ID, openWorkout, logPrefilled, savedWorkout, fakePasskey } from "./helpers.ts";
import { serverSessions, syncedSession, sheetSession, savedCursor } from "./server-history.ts";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-04T12:00:00"));
  await mockServer(page, "signed-in", planApprovalFeed());
});
for (const [name, label] of [
  ["week", "Today"],
  ["today", "Today"],
  ["history", "History"],
  ["progress", "History"],
  ["next", "Up next"],
] as const) {
  test(name + " opens its tab", async ({ page }) => {
    await page.goto("/?tab=" + name);
    await expect(tab(page, label)).toHaveAttribute("aria-current", "page");
    if (name === "next") {
      await expect(page.getByRole("button", { name: "Start this workout" })).toBeVisible();
      expect(await savedWorkout(page)).toBeNull();
    }
    await tab(page, label === "History" ? "Today" : "History").click();
    await expect(page).not.toHaveURL(new RegExp("tab=" + name + "$"));
    await page.reload();
    await expect(tab(page, label === "History" ? "Today" : "History")).toHaveAttribute("aria-current", "page");
  });
}

test("history waits for a late seq, returns to Progress and reopens a sheet by seq", async ({ page }) => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await serverSessions(
    page,
    [syncedSession(42, "2026-01-02", "A", ["smith-squat", 80, 8, 2]), sheetSession(43, "2026-01-02", "B", ["goblet-squat", "Goblet squat", [["20", 8]]])],
    undefined,
    wait,
  );
  const request = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/sessions");
  await page.goto("/?session=42");
  await request;
  await expect(page.getByRole("status")).toHaveText("Loading…");
  await expect(weekHeading(page)).toHaveCount(0);
  release();
  await expect(page.locator("h1")).toHaveText("Session A");
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await expect(page).toHaveURL(/\?tab=history$/);
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Progress");
  await page
    .getByRole("region", { name: "Sessions", exact: true })
    .getByRole("button", { name: /Session B/ })
    .click();
  await expect(page).toHaveURL(/\?session=43$/);
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Session B");
  await page.route("**/api/**", (r) => r.abort());
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Session B");
  await page.goto("/?session=42");
  await expect(page.locator("h1")).toHaveText("Session A");
});

const proposal = planApprovalFeed().pendingProposals[0]!.id;
for (const [query, name] of [
  ["trainer=1", "Trainer notes"],
  ["question=" + PLAN_QUESTION_ID, "Plan change"],
  ["proposal=" + proposal, "Plan change"],
] as const) {
  test(query + " waits for the feed and focuses its card", async ({ page }) => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/trainer/feed", async (r) => {
      await wait;
      await r.fulfill({ json: planApprovalFeed() });
    });
    await page.goto("/?" + query);
    await expect(page.getByRole("status")).toHaveText("Loading…");
    await expect(weekHeading(page)).toHaveCount(0);
    release();
    const card = page.getByRole("region", { name });
    await expect(card).toBeFocused();
    await expect(card).toBeInViewport();
    await tab(page, "History").click();
    await expect(page).toHaveURL(/\?tab=history$/);
  });
}
for (const query of ["session=999", "question=missing", "proposal=missing"]) {
  test(query + " falls back", async ({ page }) => {
    await page.goto("/?" + query);
    await expect(weekHeading(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });
}
test("plain questions and pending proposals without approval controls are read-only", async ({ page }) => {
  await mockServer(page, "signed-in", {
    openQuestions: [{ kind: "question", id: "q", body: "How was it?", answers: [] }],
    pendingProposals: [{ id: "p", reason: "More rest", questionId: null }],
  });
  for (const [query, copy] of [
    ["question=q", "How was it?"],
    ["proposal=p", "More rest"],
  ] as const) {
    await page.goto("/?" + query);
    await expect(page.getByText(copy)).toBeVisible();
    await expect(page.getByRole("button", { name: "Accept plan change" })).toHaveCount(0);
  }
});
test("a mock passkey sign-in preserves the question", async ({ page }) => {
  await mockServer(page, "signed-out");
  await fakePasskey(page);
  await page.goto("/?question=" + PLAN_QUESTION_ID);
  const button = page.getByRole("button", { name: "Sign in with passkey" });
  await expect(button).toBeVisible();
  await mockServer(page, "signed-in", planApprovalFeed());
  await fakePasskey(page);
  await button.click();
  await expect(page.getByRole("region", { name: "Plan change" })).toBeFocused();
});
test("a logged set wins over a link", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await logPrefilled(page);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(1);
  const before = await savedWorkout(page);
  await page.goto("/?tab=next");
  await expect(page.getByText(/^session [ABC]/)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await savedWorkout(page)).toEqual(before);
});

test("Up next waits for the last workout before choosing a letter", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-07T12:00:00"));
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await serverSessions(page, [syncedSession(1, "2026-01-05", "A", ["smith-squat", 80, 8, 2])], undefined, wait);
  const request = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/sessions");
  await page.goto("/?tab=next");
  await request;
  await expect(page.getByRole("status")).toHaveText("Loading…");
  release();
  await expect(page.locator("h1")).toHaveText("Session B");
  expect(await savedWorkout(page)).toBeNull();
});

test("Up next waits for spreadsheet start weights before showing the preview", async ({ page }) => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await serverSessions(page, [sheetSession(1, "2026-01-02", "A", ["smith-squat", "Smith squat", [["80", 8]]])]);
  await page.route("**/api/sessions/spreadsheet", async (route) => {
    await wait;
    await route.fallback();
  });
  const requested = page.waitForRequest("**/api/sessions/spreadsheet");
  await page.goto("/?tab=next");
  await requested;
  await expect.poll(() => savedCursor(page)).toBe(1);
  await expect(page.getByRole("status")).toHaveText("Loading…");
  release();
  const squat = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Smith squat" }) });
  await expect(squat.locator(".target")).toHaveText("80 kg");
});

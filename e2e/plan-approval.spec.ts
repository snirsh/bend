import { expect, test, type Page, type Route } from "@playwright/test";
import { mockServer, openWeek, PLAN_QUESTION_ID, planApprovalFeed, tab, todayCard, weekHeading } from "./helpers.ts";

// Sunday 2026-01-04 with nothing logged. The trainer proposed a plan from the week of Jan 11 and asks Snir to approve it.
const SUNDAY = "2026-01-04";

const card = (page: Page) => page.getByRole("region", { name: "Plan change" });
const accept = (page: Page) => page.getByRole("button", { name: "Accept plan change" });
const reject = (page: Page) => page.getByRole("button", { name: "Reject plan change" });

type Answer = { status: number; json: unknown };

/**
 * A signed-in server whose feed lists the open question until it is answered, and whose POST /api/trainer/answers answers
 * with `reply`. Returns the bodies posted and how many times the feed was read.
 */
const serve = async (page: Page, reply: (posted: { questionId: string; body: string }) => Answer | Promise<Answer>) => {
  const seen = { posted: [] as unknown[], feedReads: 0 };
  let verdict: "accept" | "reject" | null = null;
  await mockServer(page, "signed-in");
  await page.route("**/api/trainer/feed", (route) => {
    seen.feedReads++;
    return route.fulfill({ json: planApprovalFeed(verdict) });
  });
  await page.route("**/api/trainer/answers", async (route: Route) => {
    const posted = route.request().postDataJSON() as { questionId: string; body: "accept" | "reject" };
    seen.posted.push(posted);
    const answer = await reply(posted);
    if (answer.status === 200) verdict = posted.body;
    return route.fulfill(answer);
  });
  return seen;
};

const stored = (posted: { questionId: string }): Answer => ({
  status: 200,
  json: { id: "6f1c2a9e-0000-4000-8000-0000000000c1", questionId: posted.questionId, createdAt: "2026-01-04T12:00:01.000Z" },
});

test("an open plan change shows on This Week after the Today card, with what it sets and Accept and Reject", async ({ page }) => {
  await serve(page, stored);
  await openWeek(page, SUNDAY);
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByText("Switch to the new plan from next week?", { exact: true })).toBeVisible();
  await expect(card(page).getByText("Three sessions held for four weeks.\nTime to add a day of rest between them.", { exact: true })).toBeVisible();
  await expect(card(page).getByRole("listitem")).toHaveText(["StartsWeek of Jan 11", "Training daysSun, Tue, Thu", "Sessions a week3"]);
  await expect(accept(page)).toBeEnabled();
  await expect(reject(page)).toBeEnabled();
  // Right after the Today card, before the notes.
  await expect(todayCard(page).locator("xpath=following-sibling::section[1]")).toHaveAccessibleName("Plan change");
  // 44 px targets, apart enough not to be tapped for each other.
  const [a, r] = [await accept(page).boundingBox(), await reject(page).boundingBox()];
  expect(a!.height).toBeGreaterThanOrEqual(44);
  expect(r!.height).toBeGreaterThanOrEqual(44);
  expect(r!.y - (a!.y + a!.height)).toBeGreaterThanOrEqual(16);
});

for (const [verdict, button, line] of [
  ["accept", accept, "Accepted. Your trainer can now switch to this plan."],
  ["reject", reject, "Rejected."],
] as const) {
  test(`tapping ${verdict} posts the answer, shows "${line}" and reads the feed again`, async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen = await serve(page, async (posted) => {
      await held;
      return stored(posted);
    });
    await openWeek(page, SUNDAY);
    await expect.poll(() => seen.feedReads).toBe(1);
    await button(page).click();
    // Both are off while the answer is on its way.
    await expect(accept(page)).toBeDisabled();
    await expect(reject(page)).toBeDisabled();
    release();
    await expect(card(page).getByRole("status")).toHaveText(line);
    await expect(card(page).getByRole("status")).toBeFocused();
    expect(seen.posted).toEqual([{ questionId: PLAN_QUESTION_ID, body: verdict }]);
    await expect(card(page).getByRole("button")).toHaveCount(0);
    // The next read no longer lists the question, and the answered card stays.
    await expect.poll(() => seen.feedReads).toBe(2);
    await expect(card(page).getByRole("status")).toHaveText(line);
  });
}

test("an answered card takes no focus when This Week opens again: the Today tab focuses its heading", async ({ page }) => {
  await serve(page, stored);
  await openWeek(page, SUNDAY);
  await accept(page).click();
  await expect(card(page).getByRole("status")).toBeFocused();
  await tab(page, "History").click();
  await expect(weekHeading(page)).toHaveCount(0);
  await tab(page, "Today").click();
  await expect(card(page).getByRole("status")).toHaveText("Accepted. Your trainer can now switch to this plan.");
  await expect(weekHeading(page)).toBeFocused();
});

test("a failed answer shows an error and brings the buttons back, with focus on the one pressed", async ({ page }) => {
  const seen = await serve(page, () => ({ status: 500, json: { error: "boom" } }));
  await openWeek(page, SUNDAY);
  await accept(page).focus();
  await page.keyboard.press("Enter");
  await expect(card(page).getByRole("alert")).toHaveText("Your answer was not sent. Try again.");
  await expect(accept(page)).toBeEnabled();
  await expect(reject(page)).toBeEnabled();
  await expect(accept(page)).toBeFocused();
  expect(seen.posted).toEqual([{ questionId: PLAN_QUESTION_ID, body: "accept" }]);
});

test("a 200 that is not the server's own reply counts as failed", async ({ page }) => {
  await serve(page, () => ({ status: 200, json: { ok: true } }));
  await openWeek(page, SUNDAY);
  await reject(page).click();
  await expect(card(page).getByRole("alert")).toBeVisible();
  await expect(reject(page)).toBeEnabled();
});

test("a 401 signs out and the plan change goes with the sign-in", async ({ page }) => {
  await serve(page, () => ({ status: 401, json: { error: "not signed in" } }));
  await openWeek(page, SUNDAY);
  await accept(page).click();
  await expect(card(page)).toHaveCount(0);
});

test("offline the card stays with both buttons off until the device is back online", async ({ page, context }) => {
  await serve(page, stored);
  await openWeek(page, SUNDAY);
  await expect(accept(page)).toBeEnabled();
  await context.setOffline(true);
  await expect(card(page).getByText("Connect to answer.")).toBeVisible();
  await expect(accept(page)).toBeDisabled();
  await expect(reject(page)).toBeDisabled();
  await context.setOffline(false);
  await expect(accept(page)).toBeEnabled();
  await expect(card(page).getByText("Connect to answer.")).toHaveCount(0);
});

test("at 320 px wide nothing on This Week with the plan change overflows sideways", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await serve(page, stored);
  await openWeek(page, SUNDAY);
  await expect(card(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

/** A POST /api/trainer/answers reply held until `release` is called. */
const heldReply = (answer: (posted: { questionId: string }) => Answer) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  return { release, reply: async (posted: { questionId: string }) => (await held, answer(posted)) };
};

test("an answer on its way stays on its way after leaving This Week: both buttons stay off and only one answer is sent", async ({ page }) => {
  const { release, reply } = heldReply(stored);
  const seen = await serve(page, reply);
  await openWeek(page, SUNDAY);
  await accept(page).click();
  await expect(accept(page)).toBeDisabled();
  await tab(page, "History").click();
  await expect(weekHeading(page)).toHaveCount(0);
  await tab(page, "Today").click();
  await expect(card(page)).toBeVisible();
  await expect(accept(page)).toBeDisabled();
  await expect(reject(page)).toBeDisabled();
  release();
  await expect(card(page).getByRole("status")).toHaveText("Accepted. Your trainer can now switch to this plan.");
  expect(seen.posted).toEqual([{ questionId: PLAN_QUESTION_ID, body: "accept" }]);
});

/** A passkey that always answers, so Sign in with passkey completes against the mocked ceremony. */
const fakePasskey = async (page: Page) => {
  await page.addInitScript(() => {
    const bytes = new Uint8Array([1]).buffer;
    navigator.credentials.get = async () =>
      ({
        id: "c3ludGhldGlj",
        rawId: bytes,
        type: "public-key",
        authenticatorAttachment: null,
        response: { authenticatorData: bytes, clientDataJSON: bytes, signature: bytes, userHandle: null },
        getClientExtensionResults: () => ({}),
      }) as unknown as Credential;
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/auth/login/options", (route) =>
    route.fulfill({ json: { challenge: "c3ludGhldGljLWNoYWxsZW5nZQ", rpId: "localhost", allowCredentials: [], userVerification: "required", timeout: 60000 } }),
  );
  await page.route("**/api/auth/login/verify", (route) => route.fulfill({ json: { credentialId: "synthetic" } }));
};

const signOutAndIn = async (page: Page) => {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(weekHeading(page)).toBeVisible();
};

for (const status of [401, 200]) {
  test(`a ${status} to an answer sent under an earlier sign-in leaves the new sign-in alone`, async ({ page }) => {
    await fakePasskey(page);
    const { release, reply } = heldReply((posted) => (status === 200 ? stored(posted) : { status, json: { error: "not signed in" } }));
    const seen = await serve(page, reply);
    await openWeek(page, SUNDAY);
    await accept(page).click();
    await signOutAndIn(page);
    await expect(accept(page)).toBeEnabled();
    const reads = seen.feedReads;
    const replied = page.waitForResponse("**/api/trainer/answers");
    release();
    await replied;
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    // Still signed in, the question still open under the new sign-in, and the feed not read again for the old answer.
    await expect(accept(page)).toBeEnabled();
    await expect(card(page).getByRole("status")).toHaveCount(0);
    expect(seen.feedReads).toBe(reads);
  });
}

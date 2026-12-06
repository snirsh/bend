import { expect, test } from "@playwright/test";

test("a production build opens This Week and does not show the dev fixture", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
  // The real split is still empty, so the Today card says so and offers no start.
  await expect(page.getByText("No exercises planned for session A yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Start/ })).toHaveCount(0);
  await expect(page.getByText("Squat + Row", { exact: true })).toHaveCount(0);
  await expect(page.getByText("session A", { exact: true })).toHaveCount(0);
});

test("in a production build, where the plan days are still empty, a slot's preview says so and offers no start", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Session A, .*, preview$/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session A" })).toBeFocused();
  await expect(page.getByText("No exercises planned for session A yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Start/ })).toHaveCount(0);
  await expect(page.getByText("Only the next session in the rotation can start.")).toHaveCount(0);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Session A, .*, preview$/ })).toBeFocused();
});

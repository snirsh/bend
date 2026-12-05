import { expect, test } from "@playwright/test";

test("a production build opens This Week and does not show the dev fixture", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Squat + Row", { exact: true })).toHaveCount(0);
  await expect(page.getByText("session A", { exact: true })).toHaveCount(0);
});

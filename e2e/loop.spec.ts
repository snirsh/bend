import { expect, test } from "@playwright/test";
import { expectMovePhoto, logPrefilled, openWorkout } from "./helpers.ts";

for (const colorScheme of ["dark", "light"] as const) {
  test(`the workout photo opens Cues & Form and returns focus on dismissal in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await openWorkout(page);
    const name = "Cues & Form · Smith squat";
    const trigger = page.getByRole("button", { name });
    const dialog = page.getByRole("dialog", { name });
    const thumb = trigger.getByRole("img");
    await expectMovePhoto(thumb, "smith-squat");
    await expect(thumb).toHaveCSS("width", "88px");
    await expect(thumb).toHaveCSS("height", "88px");
    await expect(trigger.locator("svg, canvas")).toHaveCount(0);
    await expect(page.locator('svg[viewBox="0 0 56 56"], canvas')).toHaveCount(0);
    await trigger.click();
    const large = dialog.getByRole("img");
    await expectMovePhoto(large, "smith-squat");
    const box = await large.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(320);
    expect(box?.height).toBe(box?.width);
    await expect(dialog).toContainText("Feet under the bar.");
    await expect(dialog).toContainText("Brace before you unlock the bar");
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    await close.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await logPrefilled(page);
    await expectMovePhoto(page.getByRole("button", { name: /Cues & Form · Chest supported row/ }).getByRole("img"), "chest-supported-row");
  });
}

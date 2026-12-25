import { expect, test } from "@playwright/test";
import { finishEarly, logPrefilled, openWorkout } from "./helpers.ts";

test("Gym mode and Apple Health links hand off the same workout across a reload", async ({ page }) => {
  const start = new Date("2026-01-05T10:00:00.000Z");
  const end = new Date("2026-01-05T10:42:36.000Z");
  await page.clock.setFixedTime(start);
  await page.goto("/");
  await openWorkout(page);
  const gym = page.getByRole("link", { name: /Gym mode/ });
  const input = encodeURIComponent(JSON.stringify({ action: "start", letter: "A" }));
  await expect(gym).toHaveAttribute("href", `shortcuts://run-shortcut?name=Bend%20Start&input=text&text=${input}`);

  await logPrefilled(page);
  await page.clock.setFixedTime(end);
  await page.reload();
  await expect(gym).toBeVisible();
  await finishEarly(page);

  const sync = page.getByRole("link", { name: "Sync to Apple Health · 43 min" });
  await expect(sync).toHaveAttribute("href", /^shortcuts:\/\/run-shortcut\?name=Bend%20Finish&input=text&text=%7B/);
  const url = new URL(await sync.evaluate((link: HTMLAnchorElement) => link.href));
  expect(JSON.parse(url.searchParams.get("text") ?? "null")).toEqual({
    action: "finish",
    letter: "A",
    workoutType: "Traditional Strength Training",
    startedAt: start.toISOString(),
    endedAt: end.toISOString(),
    durationMinutes: 43,
    sets: 2,
  });
});

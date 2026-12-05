import { expect, test } from "@playwright/test";
import { moveFiles } from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

test("after one online load, This Week reloads and stays usable offline", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
    }
  });
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
  const cached = await page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    return paths;
  });
  const chunk = (name: string) => cached.some((p) => new RegExp(`^/assets/${name}-[\\w-]+\\.js$`).test(p));
  expect(chunk("play"), "loop code cached").toBe(true);
  for (const { id } of moveFiles) {
    expect(chunk(id), `${id} chunk cached`).toBe(true);
    expect(cached).toEqual(expect.arrayContaining([`/moves/${id}-dark.webp`, `/moves/${id}-light.webp`]));
  }

  expect(cached.some((p) => p.endsWith(".woff2"))).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
  await expect(page.getByText("dev fixture", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Geist"))).toBe(true);
});

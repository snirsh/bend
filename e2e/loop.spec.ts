import { expect, test, type Page } from "@playwright/test";
import { logPrefilled, resumeOn, moveFiles, openWorkout, type MoveFile } from "./helpers.ts";
import { catalog } from "../src/plan/plan.ts";

const squat = moveFiles.find((m) => m.id === "smith-squat")!;

/** The status a still at `step` reads, e.g. "3 of 3 · bottom". */
const status = (move: MoveFile, step: number) => `${step + 1} of ${move.steps.length} · ${move.steps[step]!.label}`;
/** The step whose segment holds the key pose: the last one at or before it. */
const keyStep = (move: MoveFile) => {
  for (let i = move.steps.length - 1; i >= 0; i--) if (move.steps[i]!.keyframe <= move.keyPose) return i;
  return move.steps.length - 1;
};

const slotOf = (page: Page) => page.getByRole("group", { name: "Squat movement loop" });

// Retain the test framebuffer so readPixels can inspect it after browser compositing.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(get, {
      apply(target, canvas, [kind, options]) {
        return Reflect.apply(target, canvas, [kind, kind === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options]);
      },
    });
  });
});

const pixels = (page: Page) =>
  page.locator(".loop canvas").evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("Expected WebGL 2");
    const data = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    let hash = 0,
      opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) opaque++;
      hash = (hash * 31 + data[i]! + data[i + 1]! * 257 + data[i + 2]! * 65537) | 0;
    }
    if (opaque < canvas.width * canvas.height * 0.02 || opaque === canvas.width * canvas.height) throw new Error("Blank or solid frame");
    return hash;
  });

/** Keeps the page still for `ms` and reports whether the canvas changed. */
const changesWithin = async (page: Page, ms: number) => {
  const before = await pixels(page);
  await page.waitForTimeout(ms);
  return (await pixels(page)) !== before;
};

/** Logs sets in the fixture flow until the slot holds `id`'s loop (row is the 2nd set, bench the 7th). */
const reach = async (page: Page, id: string) => {
  const poster = page.locator(`.loop img[src="/moves/${id}-dark.webp"]`);
  for (let i = 0; i < 9 && (await poster.count()) === 0; i++) await logPrefilled(page);
  await expect(poster).toBeAttached();
};

const tabTo = async (page: Page, name: string) => {
  const target = page.getByRole("button", { name });
  await expect(target).toBeVisible();
  // An empty spot above the app bar: focus leaves the autofocused weight field and Tab starts from the top.
  await page.mouse.click(1, 1);
  for (let i = 0; i < 12 && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(target).toBeFocused();
  const ring = await target.evaluate((el) => getComputedStyle(el));
  expect(ring.outlineStyle).not.toBe("none");
  expect(parseFloat(ring.outlineWidth)).toBeGreaterThanOrEqual(2);
};

for (const move of moveFiles) {
  test(`the ${move.id} loop takes over from its poster and moves`, async ({ page }) => {
    await page.goto("/");
    await openWorkout(page);
    await reach(page, move.id);
    const slot = page.locator(".loop");
    await expect(slot.locator("canvas")).toBeVisible();
    await expect(slot.locator("picture")).toBeHidden();
    const first = await pixels(page);
    await expect.poll(() => pixels(page)).not.toBe(first);
  });
}

for (const { id, name } of catalog.filter((m) => !moveFiles.some((f) => f.id === m.id))) {
  test(`${id} animates in the logging slot`, async ({ page }) => {
    await resumeOn(page, id, name);
    await expect(page.locator(".loop canvas")).toBeVisible();
    await expect(page.locator(".loop picture")).toBeHidden();
    const first = await pixels(page);
    await expect.poll(() => pixels(page)).not.toBe(first);
  });
}

test("the loop draws nothing while the page is hidden or the slot is off screen", async ({ page }) => {
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    Object.assign(window, { frames: 0 });
    window.requestAnimationFrame = (callback) =>
      raf((now) => {
        Object.assign(window, { frames: (window as unknown as { frames: number }).frames + 1 });
        callback(now);
      });
  });
  const frames = () => page.evaluate(() => (window as unknown as { frames: number }).frames);
  /** Waits out one-shot frames (Preact schedules effects with one), then expects none for `ms`. A running loop never gets past the wait. */
  const stopsFor = async (ms: number) => {
    await expect
      .poll(async () => {
        const before = await frames();
        await page.waitForTimeout(150);
        return (await frames()) - before;
      })
      .toBe(0);
    const before = await frames();
    expect(await changesWithin(page, ms)).toBe(false);
    expect(await frames()).toBe(before);
  };
  const setHidden = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

  await page.goto("/");
  await openWorkout(page);
  await expect(page.locator(".loop canvas")).toBeVisible();
  await expect.poll(frames).toBeGreaterThan(10);

  await setHidden(true);
  await stopsFor(500);
  await setHidden(false);
  const shown = await frames();
  await expect.poll(frames).toBeGreaterThan(shown + 10);

  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "3000px";
    document.body.append(spacer);
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await stopsFor(500);
  await page.evaluate(() => window.scrollTo(0, 0));
  const back = await frames();
  await expect.poll(frames).toBeGreaterThan(back + 10);
});

test("the loop pauses and plays from the keyboard", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await tabTo(page, "Pause squat loop");
  await page.keyboard.press("Enter");

  const play = slotOf(page).getByRole("button", { name: "Play squat loop" });
  await expect(play).toBeFocused();
  await expect(slotOf(page).getByRole("status")).toHaveText(/^\d of \d · \S/);
  await expect(slotOf(page).getByRole("button", { name: "Next step" })).toBeVisible();
  expect(await changesWithin(page, 400)).toBe(false);

  await page.keyboard.press("Space");
  await expect(slotOf(page).getByRole("button", { name: "Pause squat loop" })).toBeFocused();
  await expect(slotOf(page).getByRole("status")).toHaveText("");
  await expect(slotOf(page).getByRole("button", { name: "Next step" })).toHaveCount(0);
  expect(await changesWithin(page, 400)).toBe(true);
});

test.describe("with reduced motion", () => {
  test.use({ deviceScaleFactor: 3 });

  test("the key pose shows still, and the steps go by keyboard", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await openWorkout(page);
    const slot = slotOf(page);
    await expect(slot.getByRole("button", { name: "Play squat loop" })).toBeVisible();
    await expect(page.locator(".loop canvas")).toBeVisible();
    expect(await slot.locator("canvas").evaluate((el: HTMLCanvasElement) => el.width / el.clientWidth)).toBe(2);
    const key = keyStep(squat);
    await expect(slot.getByRole("status")).toHaveText(status(squat, key));
    const keyPixels = await pixels(page);
    expect(await changesWithin(page, 400)).toBe(false);

    await tabTo(page, "Next step");
    await page.keyboard.press("Enter");
    const next = (key + 1) % squat.steps.length;
    await expect(slot.getByRole("status")).toHaveText(status(squat, next));
    expect(await pixels(page)).not.toBe(keyPixels);

    await page.keyboard.press("Shift+Tab");
    await expect(slot.getByRole("button", { name: "Previous step" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(slot.getByRole("status")).toHaveText(status(squat, key));
    expect(await pixels(page)).toBe(keyPixels);
  });

  test("follows the setting live, and a pause stands through it", async ({ page }) => {
    await page.goto("/");
    await openWorkout(page);
    const slot = slotOf(page);
    await expect(slot.getByRole("button", { name: "Pause squat loop" })).toBeVisible();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(slot.getByRole("button", { name: "Play squat loop" })).toBeVisible();
    await expect(slot.getByRole("status")).toHaveText(status(squat, keyStep(squat)));
    expect(await changesWithin(page, 400)).toBe(false);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(slot.getByRole("button", { name: "Pause squat loop" })).toBeVisible();
    expect(await changesWithin(page, 400)).toBe(true);

    await slot.getByRole("button", { name: "Pause squat loop" }).click();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(slot.getByRole("button", { name: "Play squat loop" })).toBeVisible();
    expect(await changesWithin(page, 400)).toBe(false);
  });
});

test("an invalid move file leaves the poster as the still", async ({ page }) => {
  const errors: Error[] = [];
  const warnings: string[] = [];
  page.on("pageerror", (error) => errors.push(error));
  page.on("console", (message) => message.type() === "warning" && warnings.push(message.text()));
  const invalid = 'export default { id: "smith-squat", keyframes: [] };';
  await page.route("**/assets/smith-squat-*.js", (route) => route.fulfill({ contentType: "text/javascript", body: invalid }));
  await page.route("**/src/moves/smith-squat.json*", (route) => route.fulfill({ contentType: "text/javascript", body: invalid }));
  await page.goto("/");
  await openWorkout(page);
  await expect.poll(() => warnings.length).toBe(1);
  await expect(page.getByRole("img", { name: "Squat movement loop" })).toBeVisible();
  await expect(page.locator(".loop img")).toBeVisible();
  await expect(page.locator(".loop canvas")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /squat loop/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("losing WebGL restores the poster and leaves logging usable", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  await page.locator(".loop canvas").evaluate((canvas: HTMLCanvasElement) => canvas.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect(page.locator(".loop canvas")).toHaveCount(0);
  await expect(page.locator(".loop img")).toBeVisible();
  await expect(page.getByRole("button", { name: /squat loop/ })).toHaveCount(0);
  await logPrefilled(page);
});

test("without WebGL the still remains in place", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply(target, canvas, args) {
        if (args[0] === "webgl2") {
          canvas.ownerDocument.body.dataset.noGl = "true";
          return null;
        }
        return Reflect.apply(target, canvas, args);
      },
    });
  });
  await page.goto("/");
  await openWorkout(page);
  await expect(page.locator("body")).toHaveAttribute("data-no-gl", "true");
  await expect(page.locator(".loop img")).toBeVisible();
  await expect(page.locator(".loop canvas")).toHaveCount(0);
  await logPrefilled(page);
});

test("an uncached scene keeps its poster when offline", async ({ page }) => {
  await page.route("**/loop/figurine3d.ts*", (route) => route.abort("internetdisconnected"));
  await page.goto("/");
  const failed = page.waitForEvent("requestfailed", (r) => r.url().includes("figurine3d"));
  await openWorkout(page);
  await failed;
  await expect(page.locator(".loop img")).toBeVisible();
  await expect(page.locator(".loop canvas")).toHaveCount(0);
  await logPrefilled(page);
});

test("the dialog and exercise switch release their contexts", async ({ page }) => {
  await page.goto("/");
  await openWorkout(page);
  const slot = page.locator(".loop-row canvas");
  const gl = await slot.evaluateHandle((el: HTMLCanvasElement) => el.getContext("webgl2")!);
  await page.locator(".ex-name").click();
  const enlarged = page.locator("dialog canvas");
  const detail = await enlarged.evaluateHandle((el: HTMLCanvasElement) => el.getContext("webgl2")!);
  expect(await detail.evaluate((ctx) => ctx.drawingBufferWidth)).toBeGreaterThan(180);
  await expect(page.locator(".loop-row .loop-stage")).toHaveAttribute("data-loop", "paused");
  await page.keyboard.press("Escape");
  await expect.poll(() => detail.evaluate((ctx) => ctx.isContextLost())).toBe(true);
  await logPrefilled(page);
  await expect.poll(() => gl.evaluate((ctx) => ctx.isContextLost())).toBe(true);
});

test("the poster reserves the final slot while the scene loads", async ({ page }) => {
  let release: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  await page.route("**/loop/figurine3d.ts*", async (route) => {
    requests.push(route.request().url());
    await hold;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Start workout/ })).toBeVisible();
  expect(requests).toHaveLength(0);
  await openWorkout(page);
  await expect.poll(() => requests.length).toBe(1);
  const poster = page.locator(".loop img");
  await expect(poster).toBeVisible();
  const before = await poster.boundingBox();
  release!();
  const canvas = page.locator(".loop canvas");
  await expect(canvas).toBeVisible();
  expect(await canvas.boundingBox()).toEqual(before);
});

test("a paused figure responds to theme changes without advancing", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/");
  await openWorkout(page);
  const dark = await pixels(page);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => pixels(page)).not.toBe(dark);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => pixels(page)).toBe(dark);
});

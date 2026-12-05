import { expect, test, type Page } from "@playwright/test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { nextSession } from "../src/engine/prescribe.ts";
import type { CalendarDate } from "../src/engine/types.ts";
import { devFixturePlan } from "../src/app/dev-fixture.ts";
import { logSet, startWorkout } from "../src/app/workout.ts";
import { localDate, logPrefilled, savedHistory } from "./helpers.ts";

/**
 * Two production builds on one origin. Build A is dist/ as built. Build B is a synthetic copy with a marker in
 * index.html and a new worker version, so only a page that loaded B's index.html carries the marker. The server
 * serves whichever build is current, the way a deploy swaps the files under an open app.
 */
test.use({ serviceWorkers: "allow" });

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

type VercelHeaders = { headers: { source: string; headers: { key: string; value: string }[] }[] };
const headers = Object.fromEntries(
  (JSON.parse(readFileSync("vercel.json", "utf8")) as VercelHeaders).headers.filter((r) => r.source === "/(.*)").flatMap((r) => r.headers.map((h) => [h.key, h.value])),
);

/** Ports the other suites and jobs use: 47xxx, and the e2e PORT/DEV_PORT range. */
const taken = (port: number) => port >= 47000 && port < 49000;

type Deploy = { readonly origin: string; readonly ship: () => void; readonly close: () => Promise<void> };

const deploy = async (): Promise<Deploy> => {
  const dir = mkdtempSync(join(tmpdir(), "bend-sw-update-"));
  const next = join(dir, "b");
  cpSync("dist", next, { recursive: true });
  const html = join(next, "index.html");
  writeFileSync(html, readFileSync(html, "utf8").replace("<head>", '<head><meta name="bend-build" content="b">'));
  const sw = join(next, "sw.js");
  writeFileSync(sw, readFileSync(sw, "utf8").replace(/const VERSION = "(\w+)"/, 'const VERSION = "$1b"'));

  let root = "dist";
  const listen = (): Promise<Server> =>
    new Promise((resolve) => {
      const server = createServer((req, res) => {
        const path = normalize(new URL(req.url ?? "/", "http://x").pathname).replace(/^\/+/, "") || "index.html";
        let body: Buffer;
        try {
          body = readFileSync(join(root, path));
        } catch {
          res.writeHead(404, headers).end();
          return;
        }
        res.writeHead(200, { ...headers, "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
        res.end(body);
      });
      server.listen(0, "localhost", () => resolve(server));
    });
  let server = await listen();
  while (taken((server.address() as AddressInfo).port)) {
    const busy = server;
    server = await listen();
    busy.close();
  }
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    ship: () => {
      root = next;
    },
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

const build = (page: Page) => page.evaluate(() => document.querySelector('meta[name="bend-build"]')?.getAttribute("content") ?? "a");

/** Resolves once this page is controlled. The first install claims the page without reloading it. */
const controlled = (page: Page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
  });

/** Marks this document. A reload drops the mark. */
const mark = (page: Page) => page.evaluate(() => Object.assign(window, { bendMark: true }));
const marked = (page: Page) => page.evaluate(() => (window as { bendMark?: boolean }).bendMark === true);

/** The app is shown again a minute later, past the update check's throttle. */
const showAgain = async (page: Page, at: Date) => {
  await page.clock.setFixedTime(new Date(at.getTime() + 61_000));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
};

const NOON = new Date(`${localDate(0)}T12:00:00`);

let site: Deploy;
test.beforeEach(async () => {
  site = await deploy();
});
test.afterEach(async () => {
  await site.close();
});

test("an open app picks up a new build when shown again and reloads into it", async ({ page }) => {
  await page.clock.setFixedTime(NOON);
  await page.goto(site.origin);
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
  await controlled(page);
  await mark(page);
  expect(await marked(page), "the first install does not reload").toBe(true);
  expect(await build(page)).toBe("a");

  site.ship();
  const reloaded = page.waitForEvent("load");
  await showAgain(page, NOON);
  await reloaded;
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
  expect(await build(page)).toBe("b");
  expect(await marked(page)).toBe(false);
});

test("a new build mid-workout waits until This Week to reload, and the workout stays in place until then", async ({ page }) => {
  await page.clock.setFixedTime(NOON);
  await page.goto(site.origin);
  await controlled(page);
  const today = localDate(0, NOON) as CalendarDate;
  const workout = logSet(startWorkout(nextSession([], devFixturePlan, today), devFixturePlan), { weight: 40, reps: 8, rir: 2 });
  await page.evaluate(
    (saved) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(saved, "inProgress");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    workout,
  );
  await page.reload();
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await mark(page);

  const changed = page.evaluate(() => new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })));
  site.ship();
  await showAgain(page, NOON);
  await changed;

  await logPrefilled(page);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(2);
  expect(await marked(page), "no reload mid-workout").toBe(true);

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Session [ABC] saved$/ })).toBeVisible();
  expect(await marked(page), "no reload on the finished screen").toBe(true);
  expect(await build(page)).toBe("a");

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Back to this week" }).click();
  await reloaded;
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
  expect(await build(page)).toBe("b");
  expect(await marked(page)).toBe(false);
  const history = await savedHistory(page);
  expect(history.map((s) => s.exercises.reduce((n, e) => n + e.sets.length, 0))).toEqual([2]);
});

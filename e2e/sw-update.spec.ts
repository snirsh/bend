import { expect, test, type Page } from "@playwright/test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { nextSession } from "../src/engine/prescribe.ts";
import { CHECK_EVERY_MS } from "../src/app/auto-update.ts";
import { devFixturePlan } from "../src/app/dev-fixture.ts";
import { today } from "../src/app/today.ts";
import { logSet, startWorkout, type InProgress } from "../src/app/workout.ts";
import { localDate, logPrefilled, savedHistory } from "./helpers.ts";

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

const reservedForOtherJobs = (port: number) => port >= 47000 && port < 49000;

const portOf = (server: Server) => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server is not listening on a port");
  return address.port;
};

type Deploy = { readonly origin: string; readonly ship: () => void; readonly signOut: () => void; readonly close: () => Promise<void> };

const SIGNED_OUT: Record<string, readonly [number, unknown]> = {
  "api/health": [200, { db: "ok" }],
  "api/me": [401, { error: "not signed in" }],
  "api/auth/status": [200, { registered: true }],
};

const deploy = async (): Promise<Deploy> => {
  const dir = mkdtempSync(join(tmpdir(), "bend-sw-update-"));
  const next = join(dir, "b");
  cpSync("dist", next, { recursive: true });
  const html = join(next, "index.html");
  writeFileSync(html, readFileSync(html, "utf8").replace("<head>", '<head><meta name="bend-build" content="b">'));
  const sw = join(next, "sw.js");
  writeFileSync(sw, readFileSync(sw, "utf8").replace(/const VERSION = "(\w+)"/, 'const VERSION = "$1b"'));

  let root = "dist";
  let signedOut = false;
  const listen = (): Promise<Server> =>
    new Promise((resolve) => {
      const server = createServer((req, res) => {
        const path = normalize(new URL(req.url ?? "/", "http://x").pathname).replace(/^\/+/, "") || "index.html";
        const api = signedOut ? SIGNED_OUT[path] : undefined;
        if (api) {
          res.writeHead(api[0], { ...headers, "Content-Type": "application/json" }).end(JSON.stringify(api[1]));
          return;
        }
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
  while (reservedForOtherJobs(portOf(server))) {
    const busy = server;
    server = await listen();
    busy.close();
  }
  return {
    origin: `http://localhost:${portOf(server)}`,
    ship: () => {
      root = next;
    },
    signOut: () => {
      signedOut = true;
    },
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

const build = (page: Page) => page.evaluate(() => document.querySelector('meta[name="bend-build"]')?.getAttribute("content") ?? "a");

const controlled = (page: Page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
  });

const mark = (page: Page) => page.evaluate(() => Object.assign(window, { bendMark: true }));
const marked = (page: Page) => page.evaluate(() => "bendMark" in window);

const showAgain = async (page: Page, at: Date) => {
  await page.clock.setFixedTime(new Date(at.getTime() + CHECK_EVERY_MS + 1_000));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
};

const NOON = new Date(`${localDate(0)}T12:00:00`);
const SET = { weight: 40, reps: 8, rir: 2 };
const fresh = () => startWorkout(nextSession([], devFixturePlan, today(NOON)), devFixturePlan);

/** Saves `workout` as the one in progress and reloads, so the app resumes it. */
const resume = async (page: Page, workout: InProgress) => {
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
};

let site: Deploy;
test.beforeEach(async () => {
  site = await deploy();
});
test.afterEach(async () => {
  await site.close();
});

test("an open app picks up a new build when shown again and reloads into it", async ({ page }) => {
  let loads = 0;
  page.on("load", () => void loads++);
  await page.clock.setFixedTime(NOON);
  await page.goto(site.origin);
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await mark(page);
  await controlled(page);
  await page.waitForTimeout(1_000);
  expect(loads, "the first install does not reload").toBe(1);
  expect(await marked(page)).toBe(true);
  expect(await build(page)).toBe("a");

  site.ship();
  const reloaded = page.waitForEvent("load");
  await showAgain(page, NOON);
  await reloaded;
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  expect(await build(page)).toBe("b");
  expect(await marked(page)).toBe(false);
});

test("a new build mid-workout waits until This Week to reload, and the workout stays in place until then", async ({ page }) => {
  await page.clock.setFixedTime(NOON);
  await page.goto(site.origin);
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await controlled(page);
  await resume(page, logSet(fresh(), SET));
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(1);
  await mark(page);

  const changed = page.evaluate(() => new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })));
  site.ship();
  await showAgain(page, NOON);
  await changed;

  await logPrefilled(page);
  await expect(page.locator('.pill[data-state="done"]')).toHaveCount(2);
  await expect(page.locator('.pill[data-state="done"]').nth(1)).toContainText(/ (hit|miss)$/);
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
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  expect(await build(page)).toBe("b");
  expect(await marked(page)).toBe(false);
  const history = await savedHistory(page);
  expect(history.map((s) => s.exercises.reduce((n, e) => n + e.sets.length, 0))).toEqual([2]);
});

test("a new build once every set is logged waits until This Week to reload", async ({ page }) => {
  await page.clock.setFixedTime(NOON);
  await page.goto(site.origin);
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await controlled(page);
  const started = fresh();
  await resume(
    page,
    started.order.reduce((w) => logSet(w, SET), started),
  );
  const allLogged = page.getByRole("heading", { level: 1, name: "All sets logged" });
  await expect(allLogged).toBeVisible();
  await mark(page);

  const changed = page.evaluate(() => new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })));
  site.ship();
  await showAgain(page, NOON);
  await changed;
  await page.waitForTimeout(1_000);
  expect(await marked(page), "no reload with every set logged").toBe(true);
  await expect(allLogged).toBeVisible();

  await page.getByRole("button", { name: "Finish session" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Session [ABC] saved$/ })).toBeVisible();
  expect(await marked(page), "no reload on the finished screen").toBe(true);

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Back to this week" }).click();
  await reloaded;
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  expect(await build(page)).toBe("b");
});

test("a new worker that takes over as the app leaves This Week waits for This Week", async ({ page }) => {
  let loads = 0;
  page.on("load", () => void loads++);
  site.signOut();
  await page.goto(site.origin);
  await controlled(page);
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible();
  await mark(page);

  await page.getByRole("button", { name: "Menu" }).click();
  await page.evaluate(() => {
    const sw = navigator.serviceWorker;
    const next = {};
    document.addEventListener(
      "click",
      () =>
        queueMicrotask(() => {
          Object.defineProperty(sw, "controller", { configurable: true, get: () => next });
          sw.dispatchEvent(new Event("controllerchange"));
        }),
      { once: true },
    );
  });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Continue on this device" })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(loads, "no reload as the app leaves This Week").toBe(1);
  expect(await marked(page)).toBe(true);

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Continue on this device" }).click();
  await reloaded;
  expect(loads).toBe(2);
});

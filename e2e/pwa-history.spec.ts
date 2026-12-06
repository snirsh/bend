import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { sheetSession, syncedSession } from "./server-history.ts";

// An installed app on a build from before history sync, updated in place: the case of a phone that showed 0 sessions.
test.use({ serviceWorkers: "allow" });

const WEDNESDAY = new Date("2026-01-07T12:00:00");

/** The server's sessions: two from the spreadsheet in December, Monday's A from the app, and a spreadsheet B on Tuesday. */
const ROWS = [
  sheetSession(1, "2025-12-15", "A", [
    "goblet-squat",
    "Goblet squat",
    [
      ["16", 10],
      ["18.5", 8],
    ],
  ]),
  sheetSession(2, "2025-12-17", null, ["dumbbell-row", "Dumbbell row", [["22.50", 10]]]),
  syncedSession(3, "2026-01-05", "A", ["smith-squat", 80, 8, 2], ["chest-supported-row", 60, 10, 2], ["bench-press", 60, 8, 2]),
  sheetSession(4, "2026-01-06", "B", ["goblet-squat", "Goblet squat", [["20", 8]]]),
];

/**
 * The previous build, as an installed app keeps it: a page that opens IndexedDB "bend" v1 with the two stores every build
 * before history sync made, and never reads the server's history; and its service worker, the same precache worker with
 * an older version, which answers every navigation from its cache. Like the real build (#23), the page checks for a new
 * worker when it loads and reloads when one takes over from the worker it had.
 */
const OLD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>bend</title></head>
<body><main><h1>Progress</h1><p id="count">…</p></main><script type="module" src="/old.js"></script></body></html>`;

const OLD_SCRIPT = `
const open = indexedDB.open("bend", 1);
open.onupgradeneeded = () => {
  open.result.createObjectStore("sessions", { autoIncrement: true });
  open.result.createObjectStore("state");
};
open.onsuccess = () => {
  const count = open.result.transaction("sessions").objectStore("sessions").count();
  count.onsuccess = () => (document.getElementById("count").textContent = count.result + " sessions on this device");
};
const had = navigator.serviceWorker.controller;
navigator.serviceWorker.addEventListener("controllerchange", () => had && location.reload());
navigator.serviceWorker.register("/sw.js").then((r) => r.update());
`;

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

const reservedForOtherJobs = (port: number) => port >= 47000 && port < 49000;

const portOf = (server: Server) => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server is not listening on a port");
  return address.port;
};

/** The API the app reads, signed in: GET /api/sessions pages ROWS by seq like server/history.ts, and the spreadsheet route. */
const api = (path: string, query: URLSearchParams): readonly [number, unknown] => {
  if (path === "api/health") return [200, { db: "ok" }];
  if (path === "api/me") return [200, { credentialId: "synthetic" }];
  if (path === "api/sessions")
    return [200, { sessions: ROWS.filter((r) => r.seq > Number(query.get("after") ?? 0)).map(({ sheet: _sheet, ...row }) => row), next: null }];
  if (path === "api/sessions/spreadsheet") return [200, { sessions: ROWS.flatMap((r) => (r.sheet ? [{ seq: r.seq, ...(r.sheet as object) }] : [])), truncated: false }];
  return [404, { error: "not found" }];
};

/** Serves the previous build until `ship`, then the build under test (dist), with the API above. */
const deploy = async () => {
  const old = mkdtempSync(join(tmpdir(), "bend-pwa-history-"));
  writeFileSync(join(old, "index.html"), OLD_PAGE);
  writeFileSync(join(old, "old.js"), OLD_SCRIPT);
  writeFileSync(
    join(old, "sw.js"),
    readFileSync("src/sw/sw.js", "utf8")
      .replace("__VERSION__", "000000000000")
      .replace("__ASSETS__", JSON.stringify(["/", "/index.html", "/old.js"])),
  );
  let root = old;
  const listen = (): Promise<Server> =>
    new Promise((resolve) => {
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        const path = normalize(url.pathname).replace(/^\/+/, "") || "index.html";
        if (path.startsWith("api/")) {
          const [status, body] = api(path, url.searchParams);
          res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
          return;
        }
        let body: Buffer;
        try {
          body = readFileSync(join(root, path));
        } catch {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-cache" }).end(body);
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
      root = "dist";
    },
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      rmSync(old, { recursive: true, force: true });
    },
  };
};

/** The IndexedDB "bend" database as the page sees it: its version, its stores and the keys of its state store. */
const database = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () =>
      new Promise<{ version: number; stores: string[]; state: string[] }>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const keys = db.transaction("state").objectStore("state").getAllKeys();
          keys.onsuccess = () => {
            resolve({ version: db.version, stores: [...db.objectStoreNames], state: keys.result.map(String) });
            db.close();
          };
          keys.onerror = () => reject(keys.error);
        };
      }),
  );

test("an installed app on a build from before history sync updates itself and shows the server's history with no step by hand", async ({ page }) => {
  const site = await deploy();
  try {
    await page.clock.setFixedTime(WEDNESDAY);
    await page.goto(site.origin);
    await expect(page.locator("#count")).toHaveText("0 sessions on this device");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
    });
    expect(await database(page)).toEqual({ version: 1, stores: ["sessions", "state"], state: [] });
    expect(await page.evaluate(() => caches.keys())).toEqual(["bend-000000000000"]);

    // The new build is deployed, and the app is opened again: its worker answers with the previous build, which finds the new
    // worker, and reloads into the new build once that takes over.
    site.ship();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "This Week" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/· 1 done ·/)).toBeVisible();

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
    await expect(page.locator(".history-line").getByRole("status")).toHaveText("4 sessions · 3 from your spreadsheet");
    await expect(page.locator(".history-row")).toHaveCount(4);
    await expect(page.locator(".history-row").filter({ hasText: "Spreadsheet" })).toHaveCount(3);

    // The engine has only the app's session: Monday was A, so B is up next, though the spreadsheet's last is a B.
    await page.getByRole("button", { name: "Up next", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Session B" })).toBeVisible();
    expect((await database(page)).version).toBe(1);
  } finally {
    await site.close();
  }
});

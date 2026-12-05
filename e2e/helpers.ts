import { expect, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";

export type MoveFile = { id: string; keyPose: number; steps: { keyframe: number; label: string }[] };
const MOVES = new URL("../src/moves/", import.meta.url);
/** Every move that has a file in src/moves, so a new move joins the loop specs by existing. */
export const moveFiles: readonly MoveFile[] = readdirSync(MOVES)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(new URL(f, MOVES), "utf8")));

const pad = (n: number) => String(n).padStart(2, "0");
/** The local calendar date `days` from now, as the app computes it. */
export const localDate = (days = 0, from = new Date()) => {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const same = (n: number, weight: number, reps: number, rir: number) => Array.from({ length: n }, () => ({ weight, reps, rir }));

/** One A session two days ago, so today is session B with the mockup's numbers (row 60 × 10 last time). */
export const mockupHistory = (from = new Date()) => ({
  app: "bend",
  schemaVersion: 1,
  exportedAt: from.toISOString(),
  sessions: [
    {
      date: localDate(-2, from),
      letter: "A",
      tags: [],
      exercises: [
        { exerciseId: "smith-squat", sets: same(3, 80, 8, 2) },
        {
          exerciseId: "chest-supported-row",
          sets: [
            { weight: 60, reps: 10, rir: 2 },
            { weight: 60, reps: 10, rir: 2 },
            { weight: 60, reps: 9, rir: 1 },
          ],
        },
        { exerciseId: "bench-press", sets: same(3, 60, 8, 2) },
      ],
    },
  ],
});

/** Imports a backup through the app's own menu. */
export const importBackup = async (page: Page, backup: unknown) => {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByTestId("import-file").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.getByRole("status").filter({ hasText: "Imported" })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
};

export type Letter = "A" | "B" | "C";
/** A synthetic one-set session: enough for the week rule and valid for import. */
export const sessionOn = (date: string, letter: Letter) => ({
  date,
  letter,
  tags: [],
  exercises: [{ exerciseId: "smith-squat", sets: [{ weight: 80, reps: 8, rir: 2 }] }],
});

/** Opens the app at local noon on `date` with `sessions` imported. It lands on This Week. */
export const openWeek = async (page: Page, date: string, sessions: readonly ReturnType<typeof sessionOn>[] = []) => {
  const noon = new Date(`${date}T12:00:00`);
  await page.clock.setFixedTime(noon);
  await page.goto("/");
  if (sessions.length > 0) await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: noon.toISOString(), sessions });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

export type ServerState = "unprovisioned" | "signed-in" | "signed-out" | "unregistered";

/** Answers the auth probe like a server in `state`. Routes added later take precedence, so a test can answer the ceremonies itself. */
export const mockServer = (page: Page, state: ServerState) =>
  page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health") return route.fulfill({ json: { db: state === "unprovisioned" ? "unprovisioned" : "ok" } });
    if (path === "/api/me")
      return state === "signed-in" ? route.fulfill({ json: { credentialId: "synthetic" } }) : route.fulfill({ status: 401, json: { error: "not signed in" } });
    if (path === "/api/auth/status") return route.fulfill({ json: { registered: state === "signed-out" } });
    return route.fallback();
  });

/** From This Week, opens the workout for the next session. */
export const openWorkout = async (page: Page) => {
  await page.getByRole("button", { name: /^Start workout/ }).click();
  await expect(page.getByText(/^session [ABC]/)).toBeVisible();
};

export const weightInput = (page: Page) => page.getByLabel("Weight", { exact: true });
export const repsInput = (page: Page) => page.getByLabel("Reps", { exact: true });
export const logSetButton = (page: Page) => page.getByRole("button", { name: "Log set" });

/** Logs the current set with whatever is prefilled, typing a weight when there is none. */
export const logPrefilled = async (page: Page, fallbackWeight = 40) => {
  const done = page.locator('.pill[data-state="done"]');
  const before = await done.count();
  const weight = weightInput(page);
  if ((await weight.inputValue()) === "") await weight.fill(String(fallbackWeight));
  const rir = page.getByRole("radio", { checked: true });
  if ((await rir.count()) === 0) await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  // A set counts as logged once its write commits and the ticker shows it done.
  await expect(done).toHaveCount(before + 1);
};

export const restTime = (page: Page) => page.locator('[data-timer="rest"] .time');

export const seconds = (clock: string) => {
  const [m, s] = clock.split(":").map(Number);
  return m! * 60 + s!;
};

/** Reads the saved workout in progress straight from IndexedDB. */
export const savedWorkout = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ logged: unknown[]; tags: string[] } | null>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("state").objectStore("state").get("inProgress");
          get.onsuccess = () => resolve(get.result ?? null);
          get.onerror = () => reject(get.error);
        };
      }),
  );

/** Reads the stored history straight from IndexedDB. */
export const savedHistory = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ date: string; letter: string; tags: string[]; exercises: { exerciseId: string; sets: unknown[] }[] }[]>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("sessions").objectStore("sessions").getAll();
          get.onsuccess = () => resolve(get.result);
          get.onerror = () => reject(get.error);
        };
      }),
  );

/**
 * The app's next readwrite transactions that include `store` commit, but the app hears so only once `releaseWrites` runs.
 * A write then stays pending on screen ("Saving…") while other work runs beside it. This includes a finish, which writes sessions and state together.
 */
export const holdWrites = (page: Page, store: "state" | "sessions") =>
  page.evaluate((store) => {
    const w = window as unknown as { releaseWrites?: boolean };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>) {
      const tx = transaction.apply(this, args);
      const stores = [args[0]].flat();
      if (args[1] === "readwrite" && stores.includes(store)) {
        let heard: ((this: IDBTransaction, e: Event) => unknown) | null = null;
        Object.defineProperty(tx, "oncomplete", {
          configurable: true,
          get: () => heard,
          set: (h) => {
            heard = h;
          },
        });
        tx.addEventListener("complete", (e) => {
          const deliver = () => (w.releaseWrites ? heard?.call(tx, e) : setTimeout(deliver, 10));
          deliver();
        });
      }
      return tx;
    } as IDBDatabase["transaction"];
  }, store);

export const releaseWrites = (page: Page) => page.evaluate(() => void ((window as unknown as { releaseWrites?: boolean }).releaseWrites = true));

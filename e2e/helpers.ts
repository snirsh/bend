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
  await page.getByRole("button", { name: "Close", exact: true }).click();
};

export type Letter = "A" | "B" | "C";
type SetJson = { weight: number; reps: number; rir: number };
export type SessionJson = { date: string; letter: Letter; tags: "rough-night"[]; exercises: { exerciseId: string; sets: SetJson[] }[] };

/** A synthetic one-set session: enough for the week rule and valid for import. */
export const sessionOn = (date: string, letter: Letter): SessionJson => ({
  date,
  letter,
  tags: [],
  exercises: [{ exerciseId: "smith-squat", sets: [{ weight: 80, reps: 8, rir: 2 }] }],
});

/** Opens the app at `clock` with `sessions` imported. It lands on This Week. `clock` defaults to local noon on `date`. */
export const openWeek = async (page: Page, date: string, sessions: readonly SessionJson[] = [], clock = new Date(`${date}T12:00:00`)) => {
  await page.clock.setFixedTime(clock);
  await page.goto("/");
  if (sessions.length > 0) await importBackup(page, { app: "bend", schemaVersion: 1, exportedAt: clock.toISOString(), sessions });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

/** A trainer note as GET /api/trainer/feed lists it, written at noon UTC on `day`. */
export const trainerNote = (id: string, day: string, body: string, over: Record<string, unknown> = {}) => ({
  id,
  author: "trainer",
  kind: "pre",
  sessionId: null,
  letter: "A",
  weekStart: null,
  body,
  revisionId: null,
  createdAt: `${day}T12:00:00.000Z`,
  ...over,
});

export const trainerFeed = (...notes: unknown[]) => ({ activePlan: null, pendingProposals: [], notes, openQuestions: [] });

export const PLAN_QUESTION_ID = "6f1c2a9e-0000-4000-8000-0000000000a1";

/** A synthetic plan the trainer proposed for the week of 2026-01-11, as the feed's revision shape lists it. */
const proposedPlan = {
  id: "6f1c2a9e-0000-4000-8000-0000000000b1",
  author: "trainer",
  status: "proposed",
  reason: "Three sessions held for four weeks.\nTime to add a day of rest between them.",
  basedOn: null,
  effectiveWeek: "2026-01-11",
  trainingDays: [0, 2, 4],
  slotsPerWeek: 3,
  plan: { sessions: [] },
  createdAt: "2026-01-03T12:00:00.000Z",
};

/**
 * The feed with no active plan and one proposed plan. Unanswered, its plan-approval question is open. Answered, the question
 * leaves openQuestions, and a rejected proposal leaves pendingProposals too, as server/trainer.ts lists them.
 */
export const planApprovalFeed = (verdict: "accept" | "reject" | null = null) => ({
  ...trainerFeed(),
  pendingProposals: verdict === "reject" ? [] : [{ ...proposedPlan, questionId: PLAN_QUESTION_ID, verdict }],
  openQuestions:
    verdict === null
      ? [
          {
            id: PLAN_QUESTION_ID,
            kind: "plan-approval",
            proposalId: proposedPlan.id,
            proposal: proposedPlan,
            body: "Switch to the new plan from next week?",
            options: ["accept", "reject"],
            context: null,
            createdAt: "2026-01-03T12:00:00.000Z",
            answers: [],
          },
        ]
      : [],
});

export type ServerState = "unprovisioned" | "signed-in" | "signed-out" | "unregistered";

const NOT_SIGNED_IN = { status: 401, json: { error: "not signed in" } };

/**
 * Answers the auth probe, POST /api/sessions, GET /api/sessions (no history), GET /api/trainer/feed and GET /api/progress like
 * a server in `state`. With no
 * `feed` or `progress` that endpoint is 404, as before it ships. Routes added later take precedence, so a test can answer the
 * ceremonies itself, or pass a sync on to this one with `route.fallback()`.
 */
export const mockServer = (page: Page, state: ServerState, feed?: unknown, progress?: unknown) =>
  page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/health") return route.fulfill({ json: { db: state === "unprovisioned" ? "unprovisioned" : "ok" } });
    if (path === "/api/me") return state === "signed-in" ? route.fulfill({ json: { credentialId: "synthetic" } }) : route.fulfill(NOT_SIGNED_IN);
    if (path === "/api/auth/status") return route.fulfill({ json: { registered: state === "signed-out" } });
    if (path === "/api/sessions" && request.method() === "GET") {
      if (state === "unprovisioned") return route.fulfill({ status: 503, json: { error: "not provisioned" } });
      if (state !== "signed-in") return route.fulfill(NOT_SIGNED_IN);
      return route.fulfill({ json: { sessions: [], next: null } });
    }
    if (path === "/api/sessions/spreadsheet") {
      if (state === "unprovisioned") return route.fulfill({ status: 503, json: { error: "not provisioned" } });
      if (state !== "signed-in") return route.fulfill(NOT_SIGNED_IN);
      return route.fulfill({ json: { sessions: [], truncated: false } });
    }
    if (path === "/api/sessions" && request.method() === "POST") {
      if (state === "unprovisioned") return route.fulfill({ status: 503, json: { error: "not provisioned" } });
      if (state !== "signed-in") return route.fulfill(NOT_SIGNED_IN);
      const { sessions } = request.postDataJSON() as { sessions: unknown[] };
      return route.fulfill({ json: { inserted: sessions.length, duplicates: 0 } });
    }
    if (path === "/api/trainer/feed") {
      if (state !== "signed-in") return route.fulfill(NOT_SIGNED_IN);
      return feed === undefined ? route.fulfill({ status: 404, json: { error: "not found" } }) : route.fulfill({ json: feed });
    }
    if (path === "/api/progress") {
      if (state !== "signed-in") return route.fulfill(NOT_SIGNED_IN);
      return progress === undefined ? route.fulfill({ status: 404, json: { error: "not found" } }) : route.fulfill({ json: progress });
    }
    return route.fallback();
  });

/** One session where each lift's first set is its top set and a lighter back-off set follows. */
const liftsOn = (date: string, letter: Letter, ...lifts: [id: string, weight: number, reps: number][]) => ({
  date,
  letter,
  tags: [],
  exercises: lifts.map(([exerciseId, weight, reps]) => ({
    exerciseId,
    sets: [
      { weight, reps, rir: 2 },
      { weight: weight - 5, reps, rir: 3 },
    ],
  })),
});

/** Wednesday 2026-01-07: PROGRESS_SESSIONS end on Monday this week. */
export const PROGRESS_DAY = "2026-01-07";

/**
 * Synthetic history over the 8 weeks to PROGRESS_DAY, 2 3 1 0 2 4 1 1 sessions a week. The last session logs the row and
 * the squat, so the row comes first (same session, by id), then the squat, then the bench press.
 */
export const PROGRESS_SESSIONS = [
  liftsOn("2025-11-17", "A", ["smith-squat", 70, 8], ["chest-supported-row", 55, 10], ["bench-press", 55, 8]),
  liftsOn("2025-11-19", "B", ["smith-squat", 72.5, 8], ["chest-supported-row", 55, 10], ["bench-press", 55, 8]),
  liftsOn("2025-11-24", "C", ["smith-squat", 75, 8], ["chest-supported-row", 57.5, 10], ["bench-press", 57.5, 8]),
  liftsOn("2025-11-26", "A", ["smith-squat", 75, 9], ["chest-supported-row", 57.5, 10], ["bench-press", 57.5, 8]),
  liftsOn("2025-11-28", "B", ["smith-squat", 77.5, 8], ["chest-supported-row", 60, 10], ["bench-press", 57.5, 8]),
  liftsOn("2025-12-01", "C", ["smith-squat", 77.5, 8], ["chest-supported-row", 60, 10], ["bench-press", 60, 8]),
  liftsOn("2025-12-14", "A", ["smith-squat", 80, 6], ["chest-supported-row", 60, 10], ["bench-press", 60, 8]),
  liftsOn("2025-12-16", "B", ["smith-squat", 80, 8], ["chest-supported-row", 62.5, 10], ["bench-press", 60, 8]),
  liftsOn("2025-12-21", "C", ["smith-squat", 82.5, 6], ["chest-supported-row", 62.5, 10], ["bench-press", 62.5, 8]),
  liftsOn("2025-12-23", "A", ["smith-squat", 82.5, 8], ["chest-supported-row", 62.5, 10], ["bench-press", 62.5, 8]),
  liftsOn("2025-12-25", "B", ["smith-squat", 85, 5], ["chest-supported-row", 65, 10], ["bench-press", 62.5, 8]),
  liftsOn("2025-12-27", "C", ["smith-squat", 85, 6], ["chest-supported-row", 65, 10], ["bench-press", 65, 8]),
  liftsOn("2025-12-29", "A", ["smith-squat", 85, 6], ["chest-supported-row", 65, 10], ["bench-press", 65, 8]),
  liftsOn("2026-01-05", "B", ["smith-squat", 82.5, 8], ["chest-supported-row", 65, 11]),
];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A GET /api/progress body as server/progress.ts sends it, newest first, written at UTC noon. */
export const progressBody = ({ checkins = [] as { date: string; sleepHours: number | null; bodyweightKg: number | null }[] } = {}) => ({
  revisions: [
    {
      id: id(3),
      author: "trainer",
      status: "proposed",
      reason: "Add a third training day.\nKeep Thursday optional.",
      effectiveWeek: "2026-01-11",
      createdAt: "2026-01-06T12:00:00.000Z",
      basedOn: null,
      current: false,
    },
    {
      id: id(1),
      author: "app",
      status: "active",
      reason: "Starting plan: full body A/B/C.",
      effectiveWeek: null,
      createdAt: "2025-11-15T12:00:00.000Z",
      basedOn: null,
      current: true,
    },
  ],
  weekNotes: [{ id: id(2), author: "trainer", weekStart: "2026-01-04", body: "Good start to the week.", createdAt: "2026-01-04T12:00:00.000Z" }],
  checkins,
});

/** Bodyweight and sleep for the five days to PROGRESS_DAY, newest first. */
export const CHECKINS = [
  { date: "2026-01-07", sleepHours: 7.5, bodyweightKg: 72.4 },
  { date: "2026-01-06", sleepHours: 6, bodyweightKg: 72.6 },
  { date: "2026-01-05", sleepHours: 8, bodyweightKg: 72.5 },
  { date: "2026-01-04", sleepHours: 7, bodyweightKg: 72.9 },
  { date: "2026-01-03", sleepHours: 6.5, bodyweightKg: 73.1 },
];

export const PREVIEW_DAY = "2026-01-07";

export const PREVIEW_SESSIONS: readonly SessionJson[] = [
  {
    date: "2026-01-05",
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
];

export const HISTORY_SESSIONS: readonly SessionJson[] = [
  {
    date: "2025-12-30",
    letter: "C",
    tags: [],
    exercises: [
      {
        exerciseId: "bench-press",
        sets: [
          { weight: 57.5, reps: 9, rir: 2 },
          { weight: 55, reps: 10, rir: 3 },
        ],
      },
    ],
  },
  {
    date: "2026-01-05",
    letter: "A",
    tags: [],
    exercises: [
      {
        exerciseId: "smith-squat",
        sets: [
          { weight: 80, reps: 8, rir: 2 },
          { weight: 82.5, reps: 6, rir: 1 },
          { weight: 77.5, reps: 9, rir: 3 },
        ],
      },
      {
        exerciseId: "chest-supported-row",
        sets: [
          { weight: 60, reps: 10, rir: 2 },
          { weight: 62.5, reps: 8, rir: 0 },
          { weight: 60, reps: 9, rir: 1 },
        ],
      },
      {
        exerciseId: "bench-press",
        sets: [
          { weight: 60, reps: 8, rir: 2 },
          { weight: 60, reps: 7, rir: 5 },
        ],
      },
    ],
  },
  { date: "2026-01-05", letter: "B", tags: ["rough-night"], exercises: [{ exerciseId: "smith-squat", sets: [{ weight: 70, reps: 5, rir: 4 }] }] },
];

export const openPreview = async (page: Page, slot: string) => {
  const letter = slot.slice("Session ".length, "Session ".length + 1);
  await page.getByRole("button", { name: new RegExp(`^${slot}`) }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Session ${letter}` })).toBeVisible();
};

/** This Week's Today card heading, the day truth: Training day, Rest day or Done for today. */
export const dayTitle = (page: Page) => page.getByRole("heading", { level: 2, name: /^(Training day|Rest day|Done for today)$/ });

export const weekHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "This Week" });

/** The Today card on This Week, named by its heading. */
export const todayCard = (page: Page) => page.getByRole("region", { name: /^(Training day|Rest day|Done for today)$/ });

export const tabBar = (page: Page) => page.getByRole("navigation", { name: "Main" });
export const tab = (page: Page, name: "Today" | "Up next" | "History") => tabBar(page).getByRole("button", { name, exact: true });

/** From This Week, opens Progress. */
export const openProgress = async (page: Page) => {
  await page.getByRole("button", { name: "Progress" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
};

/** From This Week, opens the workout for the next session. */
export const openWorkout = async (page: Page) => {
  await page.getByRole("button", { name: /^Start workout/ }).click();
  await expect(page.getByText(/^session [ABC]/)).toBeVisible();
};

export const expectVisibleFocus = async (page: Page) => {
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    return { tag: el.tagName, style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(ring.style, `focus ring on ${ring.tag}`).not.toBe("none");
  expect(ring.width).toBeGreaterThanOrEqual(2);
};

export const weightInput = (page: Page) => page.getByLabel("Weight", { exact: true });
export const repsInput = (page: Page) => page.getByLabel("Reps", { exact: true });
export const logSetButton = (page: Page) => page.getByRole("button", { name: "Log set" });

/** The sets shown done under `move` in the workout's day list. */
export const doneSets = (page: Page, move: string) => page.locator(".day > li", { has: page.getByText(move, { exact: true }) }).locator('.pill[data-state="done"]');

/** Logs the current set with whatever is prefilled, typing a weight when there is none. */
export const logPrefilled = async (page: Page, fallbackWeight = 40) => {
  const done = page.locator('.pill[data-state="done"]');
  const before = await done.count();
  const weight = weightInput(page);
  if ((await weight.inputValue()) === "") await weight.fill(String(fallbackWeight));
  const rir = page.getByRole("radio", { checked: true });
  if ((await rir.count()) === 0) await page.getByRole("radio", { name: "2", exact: true }).click();
  await logSetButton(page).click();
  // The set shows done at once. It counts as logged once its write has committed too, so a reload keeps it.
  await expect(done).toHaveCount(before + 1);
  await expect.poll(async () => (await savedWorkout(page))?.logged.length).toBe(before + 1);
};

/** Logs one set, then saves the session with Finish early from the menu. */
export const finishEarly = async (page: Page) => {
  await logPrefilled(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Finish early" }).click();
  await page.getByRole("button", { name: /^Tap again to save/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Session [ABC] saved$/ })).toBeVisible();
};

/** The finished screen's line that says whether the server has the session. */
export const syncLine = (page: Page) => page.getByRole("status").filter({ hasText: /^(Synced|Saved on this device)$/ });

export const restTime = (page: Page) => page.locator('[data-timer="rest"] .time');

export const seconds = (clock: string) => {
  const [m, s] = clock.split(":").map(Number);
  return m! * 60 + s!;
};

/** Reads the saved workout in progress straight from IndexedDB. */
export const savedWorkout = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ version: number; order: { exerciseId: string }[]; logged: unknown[]; tags: string[]; dropped?: unknown[] } | null>((resolve, reject) => {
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

/** Reads the client keys the server has acknowledged straight from IndexedDB. */
export const savedSyncedKeys = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("state").objectStore("state").get("syncedKeys");
          get.onsuccess = () => resolve(get.result ?? []);
          get.onerror = () => reject(get.error);
        };
      }),
  );

/**
 * The app's next readwrite transactions that include `store` commit, but the app hears so only once `releaseWrites` runs.
 * A write then stays pending while other work runs beside it. This includes a finish, which writes sessions and state together.
 */
export const holdWrites = (page: Page, store: "state" | "sessions") =>
  page.evaluate((store) => {
    const w = window as unknown as { releaseWrites?: boolean; writesHeard?: number };
    w.writesHeard = 0;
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
          const deliver = () => {
            if (!w.releaseWrites) return void setTimeout(deliver, 10);
            heard?.call(tx, e);
            w.writesHeard! += 1;
          };
          deliver();
        });
      }
      return tx;
    } as IDBDatabase["transaction"];
  }, store);

/** How many held writes the app has heard commit since `holdWrites`. */
export const writesHeard = (page: Page) => page.evaluate(() => (window as unknown as { writesHeard?: number }).writesHeard ?? 0);

export const releaseWrites = (page: Page) => page.evaluate(() => void ((window as unknown as { releaseWrites?: boolean }).releaseWrites = true));

/**
 * A synthetic active plan revision as the feed's activePlan lists it. Every day runs `moves` as straight sets of two, and
 * every weekday Sunday to Thursday trains.
 */
export const planRevision = (id: string, ...moves: string[]) => {
  const ids = moves.map((name) => name.toLowerCase().replace(/[^a-z]+/g, "-"));
  const day = (letter: Letter) => ({ letter, blocks: ids.map((exercise) => ({ kind: "straight", exercise })) });
  return {
    id,
    author: "trainer",
    status: "active",
    reason: "Synthetic plan.",
    basedOn: null,
    effectiveWeek: null,
    trainingDays: [0, 1, 2, 3, 4],
    slotsPerWeek: 3,
    plan: {
      catalog: moves.map((name, i) => ({ id: ids[i], name, equipment: "dumbbell", category: "compound", repRange: { min: 8, max: 12 }, sets: 2 })),
      days: { A: day("A"), B: day("B"), C: day("C") },
      bridgeSwaps: [],
    },
    createdAt: "2026-01-04T12:00:00.000Z",
  };
};

/** A feed whose answer a test can change: each read answers with what `set` last gave it. Takes precedence over mockServer's feed. */
export const swappableFeed = async (page: Page, first: unknown) => {
  let feed = first;
  await page.route("**/api/trainer/feed", (route) => route.fulfill({ json: feed }));
  return (next: unknown) => {
    feed = next;
  };
};

/** The id of the trainer plan stored on the device, straight from IndexedDB, or null for none. */
export const savedPlanId = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("state").objectStore("state").get("trainerPlan");
          get.onsuccess = () => {
            const stored = get.result as { kind?: string; plan?: { id?: string } } | undefined;
            resolve(stored?.kind === "plan" ? (stored.plan?.id ?? null) : null);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );

/** Resolves once the app has had its next answer from the feed. */
export const feedRead = (page: Page) => page.waitForResponse((r) => new URL(r.url()).pathname === "/api/trainer/feed");

/** Stores `plan` as the device's trainer plan straight in IndexedDB, as another tab of the app would. */
export const storePlan = (page: Page, plan: unknown) =>
  page.evaluate(
    (plan) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put({ kind: "plan", plan }, "trainerPlan");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    plan,
  );

/** Until `allowPlanWrites` or a reload, storing the trainer plan fails, as a write can fail on a full or broken disk. */
export const failPlanWrites = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { failPlanWrites?: boolean };
    w.failPlanWrites = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (w.failPlanWrites && key === "trainerPlan") throw new DOMException("synthetic write failure", "UnknownError");
      return put.call(this, value, key);
    };
  });

export const allowPlanWrites = (page: Page) => page.evaluate(() => void ((window as unknown as { failPlanWrites?: boolean }).failPlanWrites = false));

/** From the next load on, the app's first read of the stored trainer plan on each load fails. */
export const failPlanStartupReads = (page: Page) =>
  page.addInitScript(() => {
    let failed = false;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (!failed && key === "trainerPlan") {
        failed = true;
        throw new DOMException("synthetic read failure", "UnknownError");
      }
      return get.call(this, key);
    };
  });

/** The gym-proofing plan: the day's three moves, plus two catalog moves the day does not list, one of them the squat's bridge swap. */
export const gymPlan = () => {
  const base = planRevision("rev-gym", "Goblet squat", "Push-up", "Dumbbell row");
  const extra = (id: string, name: string) => ({ id, name, equipment: "dumbbell", category: "compound", repRange: { min: 8, max: 12 }, sets: 2 });
  return {
    ...base,
    plan: {
      ...base.plan,
      catalog: [...base.plan.catalog, extra("split-squat", "Split squat"), extra("inverted-row", "Inverted row")],
      bridgeSwaps: [{ from: "goblet-squat", to: "split-squat" }],
    },
  };
};

/** Wednesday, after Monday's A on the server: today is B. Split squat has history of its own; Inverted row has none. */
export const GYM_DAY = new Date("2026-01-07T12:00:00");

/** A passkey that always answers, so Sign in with passkey completes against the mocked ceremony. */
export const fakePasskey = async (page: Page) => {
  await page.addInitScript(() => {
    const bytes = new Uint8Array([1]).buffer;
    navigator.credentials.get = async () =>
      ({
        id: "c3ludGhldGlj",
        rawId: bytes,
        type: "public-key",
        authenticatorAttachment: null,
        response: { authenticatorData: bytes, clientDataJSON: bytes, signature: bytes, userHandle: null },
        getClientExtensionResults: () => ({}),
      }) as unknown as Credential;
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/auth/login/options", (route) =>
    route.fulfill({ json: { challenge: "c3ludGhldGljLWNoYWxsZW5nZQ", rpId: "localhost", allowCredentials: [], userVerification: "required", timeout: 60000 } }),
  );
  await page.route("**/api/auth/login/verify", (route) => route.fulfill({ json: { credentialId: "synthetic" } }));
};

/**
 * Opens the app with a workout in progress today on one exercise, or a superset with `pair`, one set logged, so a load
 * resumes it on the next set.
 */
export const resumeOn = async (page: Page, id: string, name: string, pair?: { id: string; name: string }) => {
  const moves = pair ? [{ id, name }, pair] : [{ id, name }];
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const workout = {
    version: 1,
    prescription: {
      date: localDate(),
      letter: "A",
      mode: "normal",
      exercises: moves.map((m) => ({ exerciseId: m.id, name: m.name, targetSets: 2, repRange: { min: 8, max: 12 }, targetReps: 8, weight: 40 })),
    },
    order: [0, 1].flatMap((setIndex) => moves.map((m) => ({ exerciseId: m.id, setIndex, block: 0 }))),
    logged: [{ weight: 40, reps: 8, rir: 2 }],
    tags: [],
  };
  await page.evaluate(
    (workout) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("state", "readwrite");
          tx.objectStore("state").put(workout, "inProgress");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    workout,
  );
  await page.reload();
  const heading = page.getByRole("heading", { level: 2, name: pair ? `${pair.name} · set 1 of 2` : `${name} · set 2 of 2`, exact: true });
  await expect(heading).toBeVisible();
  return heading;
};

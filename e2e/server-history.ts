import type { Page, Request } from "@playwright/test";

/** A set as GET /api/sessions sends it (server/history.ts). */
export type ServerSet = {
  exerciseOrder: number;
  exerciseId: string | null;
  exerciseName: string;
  setNo: number;
  /** Numeric text, as server/history.ts sends it; a number reads the same. */
  weight: string | number | null;
  weightBasis: "per_hand" | "combined" | null;
  reps: number | null;
  rir: number | null;
  done: boolean;
};

export type ServerSession = { seq: number; date: string; label: string; letter: string | null; source: string; tags: string[]; sets: ServerSet[] };

type PostedSession = { date: string; letter: string; tags: string[]; exercises: { exerciseId: string; sets: { weight: number; reps: number; rir: number }[] }[] };

/** A spreadsheet session: no RIR and no weight basis, one done set per [exercise id, weight, reps], plus one set not done. */
export const sheetSession = (seq: number, date: string, label: string, ...lifts: [id: string, weight: number, reps: number][]): ServerSession => ({
  seq,
  date,
  label,
  letter: ["A", "B", "C"].includes(label) ? label : null,
  source: "import_xlsx",
  tags: [],
  sets: lifts.flatMap(([id, weight, reps], i) => [
    { exerciseOrder: i + 1, exerciseId: id, exerciseName: id, setNo: 1, weight, weightBasis: null, reps, rir: null, done: true },
    { exerciseOrder: i + 1, exerciseId: id, exerciseName: id, setNo: 2, weight: null, weightBasis: null, reps: null, rir: null, done: false },
  ]),
});

/** A session synced from the app: one done set per [exercise id, weight, reps, rir], weights as numeric text. */
export const syncedSession = (seq: number, date: string, letter: string, ...lifts: [id: string, weight: number, reps: number, rir: number][]): ServerSession => ({
  seq,
  date,
  label: letter,
  letter,
  source: "sync",
  tags: [],
  sets: lifts.map(([id, weight, reps, rir], i) => ({
    exerciseOrder: i + 1,
    exerciseId: id,
    exerciseName: id,
    setNo: 1,
    weight: String(weight),
    weightBasis: null,
    reps,
    rir,
    done: true,
  })),
});

const isHistoryRead = (request: Request) => {
  const url = new URL(request.url());
  return request.method() === "GET" && url.pathname === "/api/sessions";
};

/**
 * The sessions table behind GET /api/sessions and POST /api/sessions, on top of mockServer: a POST stores each session it has
 * not seen as a synced row, and GET pages through the rows by seq as server/history.ts does. `answerPost` picks the status a
 * POST is answered with after it is stored, and a GET is answered once `readsWait` settles. Register it after mockServer so it answers first.
 */
export const serverSessions = async (
  page: Page,
  rows: ServerSession[] = [],
  answerPost: (nth: number) => number = () => 200,
  readsWait: Promise<void> = Promise.resolve(),
) => {
  const reads: number[] = [];
  const posts: PostedSession[][] = [];
  await page.route(
    (url) => url.pathname === "/api/sessions",
    async (route) => {
      const request = route.request();
      if (isHistoryRead(request)) {
        await readsWait;
        const after = Number(new URL(request.url()).searchParams.get("after") ?? 0);
        reads.push(after);
        return route.fulfill({ json: { sessions: rows.filter((r) => r.seq > after), next: null } });
      }
      const { sessions } = request.postDataJSON() as { sessions: PostedSession[] };
      posts.push(sessions);
      for (const s of sessions) {
        const sets = s.exercises.flatMap((e, i) =>
          e.sets.map((set, j) => ({ exerciseOrder: i + 1, exerciseId: e.exerciseId, exerciseName: e.exerciseId, setNo: j + 1, weightBasis: null, done: true, ...set })),
        );
        if (rows.some((r) => r.source === "sync" && JSON.stringify(r.sets) === JSON.stringify(sets) && r.date === s.date)) continue;
        rows.push({ seq: Math.max(0, ...rows.map((r) => r.seq)) + 1, date: s.date, label: s.letter, letter: s.letter, source: "sync", tags: s.tags, sets });
      }
      const status = answerPost(posts.length);
      return route.fulfill(status === 200 ? { json: { inserted: sessions.length, duplicates: 0 } } : { status, json: { error: "internal error" } });
    },
  );
  return { rows, reads, posts };
};

/** Wakes the app as coming back into view does, which runs a sync. */
export const wake = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** The history cursor the app keeps in IndexedDB, 0 before its first read. Call it once the app has opened its storage. */
export const savedCursor = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("bend");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("state").objectStore("state").get("historyCursor");
          get.onsuccess = () => resolve(typeof get.result === "number" ? get.result : 0);
          get.onerror = () => reject(get.error);
        };
      }),
  );

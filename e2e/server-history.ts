import type { Page, Request } from "@playwright/test";
import { sessionKey } from "../src/app/backup.ts";
import { calendarDate } from "../src/engine/dates.ts";
import { exerciseId, type LoggedSession, type SessionLetter } from "../src/engine/types.ts";

/**
 * A row of GET /api/sessions (server/history.ts): its seq and the session's client key as JSON, or null for a spreadsheet
 * row, which carries its sheet instead.
 */
export type ServerSession = { seq: number; source: string; key: unknown; sheet?: unknown };

/**
 * A spreadsheet row: GET sends it with no key and with its sheet, each move [exercise id or null, name, [[weight text, reps]]].
 * The app shows it on Progress and never prescribes from it. With no moves, it is a row as a server before sheets sent it.
 */
export const sheetSession = (
  seq: number,
  date?: string,
  letter: string | null = null,
  ...moves: [id: string | null, name: string, sets: [string, number][]][]
): ServerSession => ({
  seq,
  source: "import_xlsx",
  key: null,
  ...(date === undefined ? {} : { sheet: { date, letter, exercises: moves.map(([exerciseId, name, sets]) => ({ exerciseId, name, sets })) } }),
});

/** A session synced from the app, one set per [exercise id, weight, reps, rir], sent as its client key. */
export const syncedSession = (seq: number, date: string, letter: string, ...lifts: [id: string, weight: number, reps: number, rir: number][]): ServerSession => {
  const exercises = lifts.map(([id, weight, reps, rir]) => ({ exerciseId: exerciseId(id), sets: [{ weight, reps, rir }] }));
  return { seq, source: "sync", key: JSON.parse(sessionKey({ date: calendarDate(date), letter: letterOf(letter), exercises, tags: [] })) };
};

const letterOf = (letter: string): SessionLetter => (letter === "B" || letter === "C" ? letter : "A");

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
  const posts: LoggedSession[][] = [];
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
      const { sessions } = request.postDataJSON() as { sessions: LoggedSession[] };
      posts.push(sessions);
      for (const s of sessions) {
        // As server/sync.ts stores it: the client key, deduped on itself, and read back as JSON.
        const key = sessionKey(s);
        if (rows.some((r) => JSON.stringify(r.key) === key)) continue;
        rows.push({ seq: Math.max(0, ...rows.map((r) => r.seq)) + 1, source: "sync", key: JSON.parse(key) });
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

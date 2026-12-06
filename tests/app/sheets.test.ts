import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { sessionKey, toBackup } from "../../src/app/backup.ts";
import { pullHistory, pullSheets, readSheet, REREAD, RETRY_PAGES, SHEET_PAGES, type PageAnswer, type SheetPage } from "../../src/app/history-sync.ts";
import { liftTrends, weekCounts } from "../../src/app/progress.ts";
import { findSheet, liftSessions, sessionRows, sheetKey, sheetLifts } from "../../src/app/sessions.ts";
import { openStore, type Store } from "../../src/app/storage.ts";
import { syncPending, syncRunner, type SyncStatus } from "../../src/app/sync.ts";
import { nextSession, prescribeDay } from "../../src/engine/index.ts";
import { exerciseId, type LoggedSession } from "../../src/engine/types.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { bareSheet, reply, sheet, sheetBody, synced } from "../fixtures/server-history.ts";

const TODAY = day(30);
const a = session(day(10), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
const b = session(day(12), "B", [ex(ids.squat, same(3, 80, 8, 2))]);

const gobletDay = sheetBody(
  day(1),
  "A",
  [
    "goblet-squat",
    "Goblet squat",
    [
      ["16", 10],
      ["18.5", 8],
    ],
  ],
  [null, "Push-up", [["1", 15]]],
);
const rowDay = sheetBody(day(3), null, ["dumbbell-row", "Dumbbell row", [["22.50", 10]]]);
const benchDay = sheetBody(day(5), "C", [ids.bench, "Bench press", [["40", 10]]]);

const server = (rows: readonly { readonly seq: number }[]) => {
  const asked: number[] = [];
  const fetchPage = async (after: number): Promise<PageAnswer> => {
    asked.push(after);
    return { status: 200, body: reply(rows.filter((r) => r.seq > after)) };
  };
  return { asked, fetchPage };
};

/** Everything the engine, the sync and the backup read from the device. */
const engineView = async (store: Store) => {
  const history = await store.loadHistory();
  return {
    history,
    synced: await store.loadSyncedKeys(),
    next: nextSession(history, fixturePlan, TODAY),
    days: (["A", "B", "C"] as const).map((letter) => prescribeDay(history, fixturePlan, TODAY, letter)),
    backup: toBackup(history, "2026-01-31T00:00:00.000Z"),
  };
};

describe("readSheet", () => {
  test("reads each weight's numeric text exactly, and keeps the sheet's names, ids and letter", () => {
    expect(
      readSheet(
        7,
        sheetBody(
          day(1),
          "B",
          [
            "dumbbell-row",
            "Dumbbell row",
            [
              ["22.50", 10],
              ["0.1", 12],
              ["16.125", 0],
            ],
          ],
          [null, "Push-up", [["1", 15]]],
        ),
      ),
    ).toEqual({
      seq: 7,
      date: day(1),
      letter: "B",
      exercises: [
        {
          exerciseId: exerciseId("dumbbell-row"),
          name: "Dumbbell row",
          sets: [
            { weight: 22.5, reps: 10 },
            { weight: 0.1, reps: 12 },
            { weight: 16.125, reps: 0 },
          ],
        },
        { exerciseId: null, name: "Push-up", sets: [{ weight: 1, reps: 15 }] },
      ],
    });
    expect(readSheet(1, sheetBody(day(1), null))).toEqual({ seq: 1, date: day(1), letter: null, exercises: [] });
  });

  test.each<[string, unknown]>([
    ["no sheet", undefined],
    ["a sheet that is not an object", "x"],
    ["no date", { letter: null, exercises: [] }],
    ["a date that is not a day", sheetBody("2026-02-30", null)],
    ["a letter outside the rotation", sheetBody(day(1), "D")],
    ["exercises that are not a list", { date: day(1), letter: null, exercises: {} }],
    ["an exercise with no name", sheetBody(day(1), null, ["x", "", [["1", 1]]])],
    ["an exercise with an empty id", sheetBody(day(1), null, ["", "Push-up", [["1", 1]]])],
    ["an exercise with no sets", sheetBody(day(1), null, [null, "Push-up", []])],
    ["a weight as a number", sheetBody(day(1), null, [null, "Push-up", [[1 as unknown as string, 1]]])],
    ["a weight of 0", sheetBody(day(1), null, [null, "Push-up", [["0", 1]]])],
    ["a negative weight", sheetBody(day(1), null, [null, "Push-up", [["-1", 1]]])],
    ["a weight in exponent form", sheetBody(day(1), null, [null, "Push-up", [["1e3", 1]]])],
    ["a weight that is not a number", sheetBody(day(1), null, [null, "Push-up", [["abc", 1]]])],
    ["negative reps", sheetBody(day(1), null, [null, "Push-up", [["1", -1]]])],
    ["fractional reps", sheetBody(day(1), null, [null, "Push-up", [["1", 1.5]]])],
    ["reps as text", sheetBody(day(1), null, [null, "Push-up", [["1", "8" as unknown as number]]])],
    ["a set with a third value", { date: day(1), letter: null, exercises: [{ exerciseId: null, name: "Push-up", sets: [["1", 1, 2]] }] }],
  ])("%s is not read", (_, raw) => {
    expect(readSheet(1, raw)).toBeNull();
  });
});

/** Reads the app's history, then the spreadsheet sessions, as one sync run does. */
const pullBoth = async (store: Store, fetchPage: (after: number) => Promise<PageAnswer>) => ({
  history: await pullHistory(store, fetchPage, TODAY),
  sheets: await pullSheets(store, fetchPage),
});

/** A server that answers one row a page, so SHEET_PAGES pages cover SHEET_PAGES rows. */
const onePerPage = (rows: readonly { readonly seq: number }[], fail: (after: number) => boolean = () => false) => {
  const asked: number[] = [];
  const fetchPage = async (after: number): Promise<PageAnswer> => {
    asked.push(after);
    if (fail(after)) throw new TypeError("Failed to fetch");
    const next = rows.filter((r) => r.seq > after);
    return { status: 200, body: reply(next.slice(0, 1), next.length > 1) };
  };
  return { asked, fetchPage };
};

const appRow = (seq: number) => synced(seq, session(day(seq % 28), "A", [ex(ids.bench, same(1, 40 + seq, 8, 2))]));

describe("spreadsheet sessions, read apart from the app's history", () => {
  const rows = [sheet(101, gobletDay), sheet(102, rowDay), synced(103, a), sheet(104, benchDay), synced(105, b)];

  test("are stored apart from the app's sessions, which alone are history, synced and sent", async () => {
    const store = await openStore(new IDBFactory());
    expect(await pullBoth(store, server(rows).fetchPage)).toEqual({ history: { kind: "complete", history: [a, b] }, sheets: "loaded" });
    expect((await store.loadSheets()).map((s) => [s.seq, s.date, s.letter])).toEqual([
      [101, day(1), "A"],
      [102, day(3), null],
      [104, day(5), "C"],
    ]);
    expect(await store.loadSyncedKeys()).toEqual(new Set([a, b].map(sessionKey)));
    const sent: (readonly LoggedSession[])[] = [];
    await syncPending(store, async (batch) => {
      sent.push(batch);
      return 200;
    });
    expect(sent).toEqual([]);
  });

  test("the engine, the sync and the backup see exactly what they would with no spreadsheet rows", async () => {
    const withSheets = await openStore(new IDBFactory());
    await pullBoth(withSheets, server(rows).fetchPage);
    const without = await openStore(new IDBFactory());
    await pullBoth(without, server(rows.filter((r) => r.source !== "import_xlsx")).fetchPage);
    expect(await withSheets.loadSheets()).toHaveLength(3);
    expect(await without.loadSheets()).toEqual([]);
    expect(await engineView(withSheets)).toEqual(await engineView(without));
    // The rotation follows the app sessions only: B came last, so C is next, though the newest sheet is a C.
    expect((await engineView(withSheets)).next.letter).toBe("C");
    expect(JSON.stringify((await engineView(withSheets)).backup)).not.toContain("Goblet squat");
  });

  test("a device that read the spreadsheet rows before they were stored reads them from the start once, adding no app session twice", async () => {
    // As #29 left a device: every row read and the cursor at the last, with no spreadsheet sessions and no spreadsheet cursor.
    const store = await openStore(new IDBFactory());
    await pullHistory(store, server(rows.map((r) => (r.source === "import_xlsx" ? bareSheet(r.seq) : r))).fetchPage, TODAY);
    expect(await store.loadHistoryCursor()).toBe(105);
    const after = server(rows);
    expect(await pullBoth(store, after.fetchPage)).toEqual({ history: { kind: "complete", history: [a, b] }, sheets: "loaded" });
    expect(after.asked).toEqual([105 - REREAD, 0]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadSheetCursor()).toBe(105);

    const again = server(rows);
    await pullBoth(store, again.fetchPage);
    expect(again.asked).toEqual([105 - REREAD, 105 - REREAD]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadHistory()).toEqual([a, b]);
  });

  test("a spreadsheet row whose sheet does not read is kept, the rows after it are stored, and a later read stores it", async () => {
    const store = await openStore(new IDBFactory());
    const later = [sheet(101, rowDay), sheet(102, { date: "no" }), synced(103, a), sheet(104, benchDay)];
    expect(await pullBoth(store, server(later).fetchPage)).toEqual({ history: { kind: "complete", history: [a] }, sheets: "failed" });
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 104]);
    expect(await store.loadUnreadSheets()).toEqual(new Map([[102, 1]]));

    const fixed = server([sheet(101, rowDay), sheet(102, gobletDay), synced(103, a), sheet(104, benchDay)]);
    expect((await pullBoth(store, fixed.fetchPage)).sheets).toBe("loaded");
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadUnreadSheets()).toEqual(new Map());
  });

  test("an unread row that never reads does not stop the spreadsheet rows after it, or the app's history", async () => {
    const store = await openStore(new IDBFactory());
    const long = Array.from({ length: 60 }, (_, i) => (i === 0 ? bareSheet(1) : i % 2 ? sheet(i + 1, rowDay) : appRow(i + 1)));
    for (let run = 0; run < 5; run++) await pullBoth(store, onePerPage(long).fetchPage);
    expect(await store.loadHistoryCursor()).toBe(60);
    expect(await store.loadHistory()).toHaveLength(29);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual(long.filter((r) => r.source === "import_xlsx" && r.seq !== 1).map((r) => r.seq));
    expect([...(await store.loadUnreadSheets()).keys()]).toEqual([1]);
  });

  test("goes on run by run past one run's page cap, rereading REREAD rows before where it stopped", async () => {
    const store = await openStore(new IDBFactory());
    const long = Array.from({ length: 100 }, (_, i) => (i % 3 === 0 ? appRow(i + 1) : sheet(i + 1, sheetBody(day(i % 28), null))));
    await pullHistory(store, server(long).fetchPage, TODAY);
    const outcomes: string[] = [];
    const starts: number[] = [];
    for (let run = 0; run < 8; run++) {
      const paged = onePerPage(long);
      const pulled = await pullSheets(store, paged.fetchPage);
      outcomes.push(pulled);
      starts.push(paged.asked[0]!);
      if (pulled === "loaded") break;
    }
    expect(outcomes.slice(0, -1).every((o) => o === "more")).toBe(true);
    expect(outcomes.at(-1)).toBe("loaded");
    // Each run starts REREAD rows before the last row the previous one stored.
    expect(starts.slice(0, 2)).toEqual([0, Math.max(0, SHEET_PAGES + 1 - REREAD)]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual(long.filter((r) => r.source === "import_xlsx").map((r) => r.seq));
  });

  test("a row that commits late, before where the last read stopped, is found on the next run", async () => {
    const store = await openStore(new IDBFactory());
    const rows60 = Array.from({ length: 60 }, (_, i) => appRow(i + 1));
    await pullBoth(store, server(rows60).fetchPage);
    expect(await store.loadSheetCursor()).toBe(60);
    // Row 49 was given its seq before 60 but commits after the read.
    const late = [...rows60.slice(0, 48), sheet(49, rowDay), ...rows60.slice(49)].sort((x, y) => x.seq - y.seq);
    expect((await pullBoth(store, server(late).fetchPage)).sheets).toBe("loaded");
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([49]);
  });

  test("a failed request for one unread row does not stop the others being read, and retries stay within RETRY_PAGES", async () => {
    const store = await openStore(new IDBFactory());
    const rows = Array.from({ length: 300 }, (_, i) => ([0, 100, 200].includes(i) ? sheet(i + 1, { date: "no" }) : appRow(i + 1)));
    await pullBoth(store, server(rows).fetchPage);
    expect([...(await store.loadUnreadSheets()).keys()]).toEqual([1, 101, 201]);
    const fixed = rows.map((r) => (r.source === "import_xlsx" ? sheet(r.seq, rowDay) : r));
    // The request for row 1 fails; rows 101 and 201 are still read.
    const paged = server(fixed);
    const failing = async (after: number) => (after === 0 ? Promise.reject(new TypeError("Failed to fetch")) : paged.fetchPage(after));
    expect(await pullSheets(store, failing)).toBe("failed");
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 201]);
    expect([...(await store.loadUnreadSheets()).keys()]).toEqual([1]);

    const many = Array.from({ length: 400 }, (_, i) => (i % 20 === 0 ? sheet(i + 1, { date: "no" }) : appRow(i + 1)));
    const capped = await openStore(new IDBFactory());
    await pullBoth(capped, server(many).fetchPage);
    const counted = server(many);
    await pullSheets(capped, counted.fetchPage);
    expect(counted.asked.length).toBeLessThanOrEqual(1 + RETRY_PAGES);
    // Failed requests count too, so a run that fails at every unread row still stops at RETRY_PAGES of them.
    const cursor = await capped.loadSheetCursor();
    const refusing = server(many);
    let attempts = 0;
    const failingRetries = async (after: number) => {
      attempts++;
      return after < cursor - REREAD ? Promise.reject(new TypeError("Failed to fetch")) : refusing.fetchPage(after);
    };
    expect(await pullSheets(capped, failingRetries)).toBe("failed");
    expect(attempts).toBe(1 + RETRY_PAGES);
    // A retry never moves the spreadsheet cursor back.
    expect(await capped.loadSheetCursor()).toBe(cursor);
  });

  test("the row tried least is tried first, so one that never reads does not keep the others from their turn", async () => {
    const store = await openStore(new IDBFactory());
    const rows = Array.from({ length: 700 }, (_, i) => (i % 100 === 0 ? sheet(i + 1, { date: "no" }) : appRow(i + 1)));
    await pullBoth(store, server(rows).fetchPage);
    const unread = [...(await store.loadUnreadSheets()).keys()];
    expect(unread).toHaveLength(7);
    // Each run reads up to RETRY_PAGES rows, the least tried first, so in two runs every row is read again.
    const tried = new Set<number>();
    for (let run = 0; run < 2; run++) {
      const counted = onePerPage(rows);
      await pullSheets(store, counted.fetchPage);
      for (const after of counted.asked) if (unread.includes(after + 1)) tried.add(after + 1);
    }
    expect([...tried].sort((x, y) => x - y)).toEqual(unread);
  });

  test("a row whose request keeps failing goes behind the others, so over runs every unread row is tried", async () => {
    const store = await openStore(new IDBFactory());
    const rows = Array.from({ length: 700 }, (_, i) => (i % 100 === 0 ? sheet(i + 1, { date: "no" }) : appRow(i + 1)));
    await pullBoth(store, server(rows).fetchPage);
    const unread = [...(await store.loadUnreadSheets()).keys()];
    // The request at each of the first RETRY_PAGES unread rows always fails.
    const failing = new Set(unread.slice(0, RETRY_PAGES).map((seq) => seq - 1));
    const tried = new Set<number>();
    for (let run = 0; run < 2; run++) {
      const paged = onePerPage(rows);
      await pullSheets(store, async (after) => {
        if (unread.includes(after + 1)) tried.add(after + 1);
        return failing.has(after) ? Promise.reject(new TypeError("Failed to fetch")) : paged.fetchPage(after);
      });
    }
    expect([...tried].sort((x, y) => x - y)).toEqual(unread);
  });

  test("a stale page that did not see an unread spreadsheet row cannot drop it, whatever order the pages land in", async () => {
    const store = await openStore(new IDBFactory());
    const page = (over: Partial<SheetPage>): SheetPage => ({ sheets: [], unread: [], cursor: 0, ...over });
    await store.addSheets(page({ unread: [5], cursor: 10 }));
    // Another tab's page from before row 5 was visible, further along, lands after.
    await store.addSheets(page({ cursor: 20 }));
    expect([...(await store.loadUnreadSheets()).keys()]).toEqual([5]);
    // Once its sheet is stored, a stale page that still saw it unread does not bring it back.
    await store.addSheets(page({ sheets: [readSheet(5, rowDay)!] }));
    await store.addSheets(page({ unread: [5] }));
    expect(await store.loadUnreadSheets()).toEqual(new Map());
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([5]);
  });

  test("the runner keeps loading through a read capped at its pages and goes on until every sheet is stored", async () => {
    const store = await openStore(new IDBFactory());
    const long = Array.from({ length: 70 }, (_, i) => (i % 3 === 0 ? appRow(i + 1) : sheet(i + 1, sheetBody(day(i % 28), null))));
    const statuses: SyncStatus[] = [];
    const run = syncRunner({
      now: () => ({ store, auth: { kind: "signed-in" }, online: true }),
      send: async () => 200,
      fetchPage: onePerPage(long).fetchPage,
      learn: () => undefined,
      pulled: () => undefined,
      sheetsPulled: () => undefined,
      onSignedOut: () => undefined,
      status: (st) => void statuses.push(st),
      clock: () => 0,
    });
    await run();
    expect(statuses.at(-1)).toEqual({ kind: "ok", complete: true, sheets: "loaded" });
    expect(statuses.filter((st) => st.kind === "ok" && st.sheets === "failed")).toEqual([]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual(long.filter((r) => r.source === "import_xlsx").map((r) => r.seq));
  });

  test("spreadsheet sessions last across reopening the store", async () => {
    const idb = new IDBFactory();
    await pullBoth(await openStore(idb), server(rows).fetchPage);
    expect((await (await openStore(idb)).loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
  });
});

describe("spreadsheet sessions in Progress", () => {
  const sheets = [readSheet(101, gobletDay)!, readSheet(102, rowDay)!, readSheet(104, benchDay)!];

  test("join the lift trends: an id the app knows merges with its sessions, a name alone is its own lift", () => {
    const trends = liftTrends([a, ...sheets.map(sheetLifts)]);
    const bench = trends.find((t) => t.exerciseId === ids.bench)!;
    expect(bench.points.map((p) => [p.date, p.weight])).toEqual([
      [day(5), 40],
      [day(10), 60],
    ]);
    expect(trends.find((t) => t.exerciseId === exerciseId("Push-up"))?.latest).toEqual({ date: day(1), weight: 1, reps: 15 });
    expect(trends.find((t) => t.exerciseId === exerciseId("goblet-squat"))?.best).toEqual({ date: day(1), weight: 18.5, reps: 8 });
  });

  test("on one date the app's session is the latest in the lift trends, as the session list puts it first", () => {
    const sameDay = readSheet(200, sheetBody(day(10), "B", [ids.bench, "Bench press", [["40", 10]]]))!;
    const [bench] = liftTrends(liftSessions([a], [sameDay]));
    expect(bench!.latest).toEqual({ date: day(10), weight: 60, reps: 8 });
    expect(sessionRows([a], [sameDay])[0]!.sheet).toBe(false);
  });

  test("count toward sessions per week", () => {
    expect(weekCounts([a, ...sheets], TODAY).reduce((n, w) => n + w.count, 0)).toBe(4);
  });

  test("list newest first with the app's, marked as from the spreadsheet, and open by their own key", () => {
    const rows = sessionRows([a, b], sheets);
    expect(rows.map((r) => [r.date, r.letter, r.sheet, r.sets])).toEqual([
      [day(12), "B", false, 3],
      [day(10), "A", false, 3],
      [day(5), "C", true, 1],
      [day(3), null, true, 1],
      [day(1), "A", true, 3],
    ]);
    expect(rows[2]!.key).toBe(sheetKey(sheets[2]!));
    expect(findSheet(sheets, rows[2]!.key)).toBe(sheets[2]!);
    expect(findSheet(sheets, sessionKey(a))).toBeNull();
  });
});

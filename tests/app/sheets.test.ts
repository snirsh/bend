import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { sessionKey, toBackup } from "../../src/app/backup.ts";
import { pullHistory, readSheet, REREAD, type PageAnswer } from "../../src/app/history-sync.ts";
import { liftTrends, weekCounts } from "../../src/app/progress.ts";
import { findSheet, sessionRows, sheetKey, sheetLifts } from "../../src/app/sessions.ts";
import { openStore, type Store } from "../../src/app/storage.ts";
import { syncPending } from "../../src/app/sync.ts";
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

/** Writes one key of the "state" store as an earlier build left it: `undefined` deletes it, as a build that never wrote it. */
const put = (idb: IDBFactory, key: string, value: unknown) =>
  new Promise<void>((resolve, reject) => {
    const open = idb.open("bend");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("state", "readwrite");
      if (value === undefined) tx.objectStore("state").delete(key);
      else tx.objectStore("state").put(value, key);
      tx.oncomplete = () => {
        open.result.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });

const forget = (idb: IDBFactory, key: string) => put(idb, key, undefined);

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

describe("pullHistory with spreadsheet rows", () => {
  const rows = [sheet(101, gobletDay), sheet(102, rowDay), synced(103, a), sheet(104, benchDay), synced(105, b)];

  test("stores spreadsheet sessions apart from the app's, which alone are history, synced and sent", async () => {
    const store = await openStore(new IDBFactory());
    expect(await pullHistory(store, server(rows).fetchPage, TODAY)).toEqual({ kind: "complete", history: [a, b] });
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
    await pullHistory(withSheets, server(rows).fetchPage, TODAY);
    const without = await openStore(new IDBFactory());
    await pullHistory(without, server(rows.filter((r) => r.source !== "import_xlsx")).fetchPage, TODAY);
    expect(await withSheets.loadSheets()).toHaveLength(3);
    expect(await without.loadSheets()).toEqual([]);
    expect(await engineView(withSheets)).toEqual(await engineView(without));
    // The rotation follows the app sessions only: B came last, so C is next, though the newest sheet is a C.
    expect((await engineView(withSheets)).next.letter).toBe("C");
    expect(JSON.stringify((await engineView(withSheets)).backup)).not.toContain("Goblet squat");
  });

  test("a device that read the spreadsheet rows before they were stored reads them once from the start, adding no app session twice", async () => {
    // As #29 left a device: every row read, the cursor at the last, no spreadsheet sessions and no spreadsheet cursor.
    const idb = new IDBFactory();
    await pullHistory(await openStore(idb), server(rows.map((r) => (r.source === "import_xlsx" ? bareSheet(r.seq) : r))).fetchPage, TODAY);
    await put(idb, "readSeqs", [101, 102, 103, 104, 105]);
    await forget(idb, "sheetCursor");
    await forget(idb, "sheetSessions");
    const store = await openStore(idb);
    expect(await store.loadReadSeqs()).toEqual(new Set([101, 102, 103, 104, 105]));
    expect(await store.loadHistoryCursor()).toBe(105);
    expect(await store.loadSheets()).toEqual([]);

    const after = server(rows);
    expect(await pullHistory(store, after.fetchPage, TODAY)).toEqual({ kind: "complete", history: [a, b] });
    expect(after.asked).toEqual([0]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadHistoryCursor()).toBe(105);
    expect(await store.loadSheetCursor()).toBe(105);

    // Once is enough: the next read starts from the cursor again, and stores nothing twice.
    const again = server(rows);
    await pullHistory(store, again.fetchPage, TODAY);
    expect(again.asked).toEqual([105 - REREAD]);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadHistory()).toEqual([a, b]);
  });

  test("a spreadsheet row read again inside the re-read window is not stored twice", async () => {
    const store = await openStore(new IDBFactory());
    await pullHistory(store, server(rows).fetchPage, TODAY);
    await pullHistory(store, server([...rows, sheet(106, gobletDay)]).fetchPage, TODAY);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104, 106]);
  });

  test("a spreadsheet row whose sheet does not read is not recorded as read, and a later run that reads it stores it", async () => {
    const store = await openStore(new IDBFactory());
    const later = [sheet(101, rowDay), sheet(102, { date: "no" }), synced(103, a), sheet(104, benchDay)];
    await pullHistory(store, server(later).fetchPage, TODAY);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 104]);
    expect(await store.loadHistory()).toEqual([a]);
    expect(await store.loadReadSeqs()).toEqual(new Set([101, 103, 104]));
    expect(await store.loadSheetCursor()).toBe(101);
    expect(await store.loadHistoryCursor()).toBe(104);

    // A server that sends no sheet at all, as one rolled back to before sheets would, leaves every spreadsheet row to read later.
    const fixed = server([sheet(101, rowDay), sheet(102, gobletDay), synced(103, a), sheet(104, benchDay)]);
    await pullHistory(store, fixed.fetchPage, TODAY);
    expect((await store.loadSheets()).map((s) => s.seq)).toEqual([101, 102, 104]);
    expect(await store.loadHistory()).toEqual([a]);
    expect(await store.loadSheetCursor()).toBe(104);
  });

  test("a spreadsheet row with no sheet holds the spreadsheet cursor and is read from it on every run until it reads", async () => {
    const store = await openStore(new IDBFactory());
    const rows = Array.from({ length: 80 }, (_, i) => (i === 9 ? bareSheet(i + 1) : synced(i + 1, session(day(i % 28), "A", [ex(ids.bench, same(1, 40 + i, 8, 2))]))));
    await pullHistory(store, server(rows).fetchPage, TODAY);
    expect(await store.loadSheetCursor()).toBe(9);
    const again = server(rows);
    await pullHistory(store, again.fetchPage, TODAY);
    expect(again.asked).toEqual([0]);
    expect(await store.loadHistory()).toHaveLength(79);
  });

  test("spreadsheet sessions last across reopening the store", async () => {
    const idb = new IDBFactory();
    await pullHistory(await openStore(idb), server(rows).fetchPage, TODAY);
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

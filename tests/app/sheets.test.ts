import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { sessionKey, toBackup } from "../../src/app/backup.ts";
import { pullHistory, type PageAnswer } from "../../src/app/history-sync.ts";
import { liftTrends, weekCounts } from "../../src/app/progress.ts";
import { findSheet, liftSessions, sessionRows, sheetKey, sheetLifts } from "../../src/app/sessions.ts";
import { parseSpreadsheet, readSheet } from "../../src/app/spreadsheet.ts";
import { openStore, type Store } from "../../src/app/storage.ts";
import { syncPending } from "../../src/app/sync.ts";
import { nextSession, prescribeDay } from "../../src/engine/index.ts";
import { exerciseId, type LoggedSession } from "../../src/engine/types.ts";
import { day, ex, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { reply, sheet, synced } from "../fixtures/server-history.ts";

const TODAY = day(30);
const a = session(day(10), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
const b = session(day(12), "B", [ex(ids.squat, same(3, 80, 8, 2))]);

/** A session as GET /api/sessions/spreadsheet sends it: each exercise [exercise id or null, name, [[weight text, reps], ...]]. */
const sheetBody = (seq: number, date: string, letter: string | null, ...exercises: [id: string | null, name: string, sets: [string, number][]][]) => ({
  seq,
  date,
  letter,
  exercises: exercises.map(([exerciseId, name, sets]) => ({ exerciseId, name, sets })),
});

const gobletDay = sheetBody(
  101,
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
const rowDay = sheetBody(102, day(3), null, ["dumbbell-row", "Dumbbell row", [["22.50", 10]]]);
const benchDay = sheetBody(104, day(5), "C", [ids.bench, "Bench press", [["40", 10]]]);

/** Everything the engine, the sync and the backup read from the device. */
const engineView = async (store: Store) => {
  const history = await store.loadHistory();
  return {
    history,
    synced: await store.loadSyncedKeys(),
    read: await store.loadReadSeqs(),
    cursor: await store.loadHistoryCursor(),
    next: nextSession(history, fixturePlan, TODAY),
    days: (["A", "B", "C"] as const).map((letter) => prescribeDay(history, fixturePlan, TODAY, letter)),
    backup: toBackup(history, "2026-01-31T00:00:00.000Z"),
  };
};

describe("readSheet", () => {
  test("reads each weight's numeric text exactly, and keeps the sheet's seq, names, ids and letter", () => {
    expect(
      readSheet(
        sheetBody(
          7,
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
    expect(readSheet(sheetBody(1, day(1), null))).toEqual({ seq: 1, date: day(1), letter: null, exercises: [] });
  });

  test.each<[string, unknown]>([
    ["no session", undefined],
    ["a session that is not an object", "x"],
    ["no seq", { date: day(1), letter: null, exercises: [] }],
    ["a seq of 0", sheetBody(0, day(1), null)],
    ["no date", { seq: 1, letter: null, exercises: [] }],
    ["a date that is not a day", sheetBody(1, "2026-02-30", null)],
    ["a letter outside the rotation", sheetBody(1, day(1), "D")],
    ["exercises that are not a list", { seq: 1, date: day(1), letter: null, exercises: {} }],
    ["an exercise with no name", sheetBody(1, day(1), null, ["x", "", [["1", 1]]])],
    ["an exercise with an empty id", sheetBody(1, day(1), null, ["", "Push-up", [["1", 1]]])],
    ["an exercise with no sets", sheetBody(1, day(1), null, [null, "Push-up", []])],
    ["a weight as a number", sheetBody(1, day(1), null, [null, "Push-up", [[1 as unknown as string, 1]]])],
    ["a weight of 0", sheetBody(1, day(1), null, [null, "Push-up", [["0", 1]]])],
    ["a negative weight", sheetBody(1, day(1), null, [null, "Push-up", [["-1", 1]]])],
    ["a weight in exponent form", sheetBody(1, day(1), null, [null, "Push-up", [["1e3", 1]]])],
    ["a weight that is not a number", sheetBody(1, day(1), null, [null, "Push-up", [["abc", 1]]])],
    ["negative reps", sheetBody(1, day(1), null, [null, "Push-up", [["1", -1]]])],
    ["fractional reps", sheetBody(1, day(1), null, [null, "Push-up", [["1", 1.5]]])],
    ["reps as text", sheetBody(1, day(1), null, [null, "Push-up", [["1", "8" as unknown as number]]])],
  ])("%s is not read", (_, raw) => {
    expect(readSheet(raw)).toBeNull();
  });
});

describe("parseSpreadsheet", () => {
  test("reads every session, and whether the server left some out", () => {
    expect(parseSpreadsheet({ sessions: [gobletDay, rowDay], truncated: false })).toEqual({ sessions: [readSheet(gobletDay)!, readSheet(rowDay)!], truncated: false });
    expect(parseSpreadsheet({ sessions: [], truncated: true })).toEqual({ sessions: [], truncated: true });
  });

  test("a session that does not read is left out, and the answer then counts as cut short", () => {
    expect(parseSpreadsheet({ sessions: [gobletDay, { seq: 2, date: "no" }], truncated: false })).toEqual({ sessions: [readSheet(gobletDay)!], truncated: true });
  });

  test.each<[unknown]>([[null], [undefined], ["x"], [[]], [{ sessions: [] }], [{ truncated: false }], [{ sessions: {}, truncated: false }]])(
    "%p is no answer",
    (body) => {
      expect(parseSpreadsheet(body)).toBeNull();
    },
  );
});

describe("the stored spreadsheet answer", () => {
  test("is none until one is saved, and each new answer replaces the last whole, so it never grows past one answer", async () => {
    const store = await openStore(new IDBFactory());
    expect(await store.loadSpreadsheet()).toBeNull();
    await store.saveSpreadsheet({ sessions: [gobletDay, rowDay, benchDay], truncated: false });
    expect((await store.loadSpreadsheet())?.sessions.map((s) => s.seq)).toEqual([101, 102, 104]);
    await store.saveSpreadsheet({ sessions: [rowDay], truncated: true });
    expect(await store.loadSpreadsheet()).toEqual({ sessions: [readSheet(rowDay)!], truncated: true });
  });

  test("lasts across reopening the store", async () => {
    const idb = new IDBFactory();
    await (await openStore(idb)).saveSpreadsheet({ sessions: [gobletDay], truncated: false });
    expect((await (await openStore(idb)).loadSpreadsheet())?.sessions.map((s) => s.seq)).toEqual([101]);
  });

  test("the engine, the sync, the read cursor and the backup see exactly what they would with none stored", async () => {
    const rows = [sheet(101), sheet(102), synced(103, a), sheet(104), synced(105, b)];
    const fetchPage = async (after: number): Promise<PageAnswer> => ({ status: 200, body: reply(rows.filter((r) => r.seq > after)) });
    const withSheets = await openStore(new IDBFactory());
    await pullHistory(withSheets, fetchPage, TODAY);
    await withSheets.saveSpreadsheet({ sessions: [gobletDay, rowDay, benchDay], truncated: false });
    const without = await openStore(new IDBFactory());
    await pullHistory(without, fetchPage, TODAY);
    expect(await engineView(withSheets)).toEqual(await engineView(without));
    // The rotation follows the app sessions only: B came last, so C is next, though the newest sheet is a C.
    expect((await engineView(withSheets)).next.letter).toBe("C");
    expect(JSON.stringify((await engineView(withSheets)).backup)).not.toContain("Goblet squat");
    const sent: (readonly LoggedSession[])[] = [];
    await syncPending(withSheets, async (batch) => {
      sent.push(batch);
      return 200;
    });
    expect(sent).toEqual([]);
    expect(await withSheets.loadHistory()).toEqual([a, b]);
    expect(await withSheets.loadSyncedKeys()).toEqual(new Set([a, b].map(sessionKey)));
  });
});

describe("spreadsheet sessions in Progress", () => {
  const sheets = [readSheet(gobletDay)!, readSheet(rowDay)!, readSheet(benchDay)!];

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
    const sameDay = readSheet(sheetBody(200, day(10), "B", [ids.bench, "Bench press", [["40", 10]]]))!;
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

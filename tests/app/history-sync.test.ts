import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { parseBackup, sessionKey, toBackup } from "../../src/app/backup.ts";
import {
  forEngine,
  fromServer,
  isFromSheet,
  markSheet,
  pullHistory,
  REREAD,
  UNKNOWN_RIR,
  withSheetMarks,
  type PageAnswer,
  type Pull,
} from "../../src/app/history-sync.ts";
import { fetchHistoryPage, type Auth } from "../../src/app/server.ts";
import { openStore, type Store } from "../../src/app/storage.ts";
import { syncPending, syncRunner } from "../../src/app/sync.ts";
import { historyWithSession, mergePulled, withPulledHistory, type Phase } from "../../src/app/ui/useSession.ts";
import { today } from "../../src/app/today.ts";
import { startWorkout, upNext } from "../../src/app/workout.ts";
import { previewDay, todaysStart } from "../../src/app/preview.ts";
import { nextSession, prescribeDay } from "../../src/engine/index.ts";
import { exerciseId, type LoggedSession } from "../../src/engine/types.ts";
import { plan } from "../../src/plan/plan.ts";
import { DEFAULT_WEEK, plusDays } from "../../src/plan/week.ts";
import { day, ex, rough, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { reply, sheet, sheetSet, synced } from "../fixtures/server-history.ts";
import { softAuthenticator } from "../server/authenticator.ts";
import { provisioned, register } from "../server/harness.ts";

const TODAY = day(30);
const DUMBBELL_ID = plan.catalog.find((e) => e.equipment === "dumbbell")!.id;
const a = session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2)), ex(ids.row, same(3, 50, 12, 1))]);
const b = rough(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
const c = session(day(4), "C", [ex(ids.rdl, same(2, 100, 6, 3))]);

const weightOf = (history: readonly LoggedSession[], letter: "A" | "B" | "C", id: string, today = TODAY) =>
  prescribeDay(history, fixturePlan, today, letter).exercises.find((e) => e.exerciseId === id)?.weight;

/** A 200 answer to GET /api/sessions with `body`. */
const ok = (body: unknown): PageAnswer => ({ status: 200, body });

/** A server whose GET /api/sessions answers from `rows` by seq, `limit` at a time, and records each `after` it was asked. */
const server = (rows: readonly { readonly seq: number }[], limit = 200) => {
  const asked: number[] = [];
  const fetchPage = async (after: number): Promise<PageAnswer> => {
    asked.push(after);
    const after_ = rows.filter((r) => r.seq > after);
    return ok(reply(after_.slice(0, limit), after_.length > limit));
  };
  return { asked, fetchPage };
};

const complete = (history: readonly LoggedSession[]): Pull => ({ kind: "complete", history });

/** Everything a pull can change on the device. */
const snapshot = async (store: Store) => ({
  history: await store.loadHistory(),
  synced: await store.loadSyncedKeys(),
  cursor: await store.loadHistoryCursor(),
  read: await store.loadReadSeqs(),
});

const storeWith = async (history: readonly LoggedSession[] = [], syncedKeys: readonly string[] = []) => {
  const store = await openStore(new IDBFactory());
  await store.addSessions(history);
  await store.markSynced(syncedKeys);
  return store;
};

const nothingSent = async (store: Store) => {
  const sent: (readonly LoggedSession[])[] = [];
  const run = await syncPending(store, async (batch) => {
    sent.push(batch);
    return 200;
  });
  return { run, sent };
};

describe("fromServer", () => {
  test("a synced session maps back to the session that was sent", () => {
    for (const s of [a, b, c]) {
      const back = fromServer(synced(1, s), TODAY);
      expect(back).toEqual(s);
      expect(back && sessionKey(back)).toBe(sessionKey(s));
    }
  });

  test("sets not done, or with no weight or reps, are dropped, then exercises with no sets, then a session with none", () => {
    const mapped = fromServer(
      sheet(1, day(1), "A", [
        sheetSet(1, "bench", 1, 60, 8),
        sheetSet(1, "bench", 2, null, null, { done: false }),
        sheetSet(1, "bench", 3, 60, 8, { done: false }),
        sheetSet(2, "row", 1, null, 10),
        sheetSet(2, "row", 2, 50, null),
        sheetSet(3, "rdl", 1, 100, 6),
      ]),
      TODAY,
    );
    expect(mapped).toEqual(session(day(1), "A", [ex(ids.bench, [{ weight: 60, reps: 8, rir: UNKNOWN_RIR }]), ex(ids.rdl, [{ weight: 100, reps: 6, rir: UNKNOWN_RIR }])]));
    expect(fromServer(sheet(1, day(1), "A", [sheetSet(1, "bench", 1, null, null, { done: false })]), TODAY)).toBeNull();
    expect(fromServer(sheet(1, day(1), "A", []), TODAY)).toBeNull();
  });

  test("a set with no RIR keeps its weight and reps but never raises the weight", () => {
    // Bench's range is 8-10: three sets of 10 at RIR 2 or less would add load.
    const topOfRange = (rir: number | null) =>
      sheet(
        1,
        day(0),
        "A",
        [1, 2, 3].map((n) => sheetSet(1, "bench", n, 60, 10, { rir })),
      );
    const unknown = fromServer(topOfRange(null), TODAY);
    expect(unknown?.exercises[0]?.sets).toEqual(same(3, 60, 10, UNKNOWN_RIR));
    expect(weightOf([unknown!], "A", ids.bench, day(2))).toBe(60);
    // The same sets with a logged RIR of 2 do add load, so the rule is what holds it back.
    expect(weightOf([fromServer(topOfRange(2), TODAY)!], "A", ids.bench, day(2))).toBe(62.5);
  });

  test("a session without a rotation letter is left out, so the rotation follows the lettered ones", () => {
    const lettered = fromServer(sheet(1, day(0), "A", [sheetSet(1, "bench", 1, 60, 8)]), TODAY);
    expect(fromServer(sheet(2, day(1), "Intro", [sheetSet(1, "bench", 1, 90, 8)]), TODAY)).toBeNull();
    expect(fromServer({ ...synced(3, a), letter: "D" }, TODAY)).toBeNull();
    expect(nextSession([lettered!], fixturePlan, TODAY).letter).toBe("B");
  });

  test("a set with no exercise id is dropped; an id the plan does not hold is kept and never prescribed from", () => {
    const mapped = fromServer(sheet(1, day(0), "A", [sheetSet(1, null, 1, 500, 8), sheetSet(2, "goblet-squat", 1, 24, 10), sheetSet(3, "bench", 1, 60, 8)]), TODAY);
    expect(mapped?.exercises.map((e) => e.exerciseId)).toEqual([exerciseId("goblet-squat"), ids.bench]);
    const prescription = prescribeDay([mapped!], fixturePlan, day(2), "A");
    expect(prescription.exercises.map((e) => e.exerciseId)).not.toContain("goblet-squat");
    expect(weightOf([mapped!], "A", ids.row, day(2))).toBeNull();
  });

  test("from the spreadsheet, a dumbbell move's sets are dropped whatever their basis, and a set above 500 kg is dropped", () => {
    const mapped = fromServer(
      sheet(1, day(0), "A", [
        sheetSet(1, DUMBBELL_ID, 1, 24, 12, { weightBasis: "combined" }),
        sheetSet(1, DUMBBELL_ID, 2, 12, 12),
        sheetSet(2, "bench", 1, 800, 8),
        sheetSet(2, "bench", 2, 500, 8),
        sheetSet(2, "bench", 3, 80, 8),
      ]),
      TODAY,
    );
    expect(mapped?.exercises).toEqual([
      ex(
        ids.bench,
        [500, 80].map((weight) => ({ weight, reps: 8, rir: UNKNOWN_RIR })),
      ),
    ]);
  });

  test("a synced session keeps its dumbbell and heavy sets, as the app logged them", () => {
    const logged = session(day(0), "A", [ex(exerciseId(DUMBBELL_ID), same(2, 12, 12, 2)), ex(ids.bench, same(1, 800, 8, 2))]);
    expect(fromServer(synced(1, logged), TODAY)).toEqual(logged);
  });

  test("a set with a weight basis is dropped, as the app's weights have none", () => {
    const mapped = fromServer(
      sheet(1, day(0), "B", [
        sheetSet(1, "raise", 1, 24, 15, { weightBasis: "combined" }),
        sheetSet(1, "raise", 2, 12, 15, { weightBasis: "per_hand" }),
        sheetSet(1, "raise", 3, 10, 15),
        sheetSet(2, "squat", 1, 80, 8, { weightBasis: "combined" }),
      ]),
      TODAY,
    );
    expect(mapped?.exercises).toEqual([ex(ids.raise, [{ weight: 10, reps: 15, rir: UNKNOWN_RIR }])]);
  });

  test.each<[string, Record<string, unknown>]>([
    ["a weight of 0", { weight: 0 }],
    ["a negative weight", { weight: -20 }],
    ["a weight that is not a number", { weight: "sixty" }],
    ["negative reps", { reps: -1 }],
    ["fractional reps", { reps: 8.5 }],
    ["an RIR above 10", { rir: 11 }],
    ["a fractional RIR", { rir: 1.5 }],
    ["done that is not true", { done: "yes" }],
    ["an empty exercise id", { exerciseId: "" }],
    ["an unknown weight basis", { weightBasis: "per_side" }],
    ["no exercise order", { exerciseOrder: null }],
  ])("a set with %s is dropped", (_, over) => {
    const mapped = fromServer(sheet(1, day(0), "A", [{ ...sheetSet(1, "bench", 1, 60, 8), ...over }, sheetSet(2, "row", 1, 50, 10)]), TODAY);
    expect(mapped?.exercises.map((e) => e.exerciseId)).toEqual([ids.row]);
  });

  test.each<[string, unknown]>([
    ["dated after today", synced(1, { ...a, date: day(31) })],
    ["dated on no real day", { ...synced(1, a), date: "2026-02-30" }],
    ["dated infinity", { ...synced(1, a), date: "infinity" }],
    ["sent without its sets", { ...synced(1, a), sets: null }],
    ["with no tags list", { ...synced(1, a), tags: null }],
    ["not an object", "session"],
    ["null", null],
  ])("a session %s is left out", (_, raw) => {
    expect(fromServer(raw, TODAY)).toBeNull();
  });

  test("a session dated today is kept, and tags other than rough-night are dropped", () => {
    expect(fromServer({ ...synced(1, { ...a, date: TODAY }), tags: ["rough-night", "late"] }, TODAY)).toEqual({ ...a, date: TODAY, tags: ["rough-night"] });
  });

  test("two exercises at one order with different ids stay two exercises", () => {
    const mapped = fromServer(sheet(1, day(0), "A", [sheetSet(1, "bench", 1, 60, 8), sheetSet(1, "row", 2, 50, 10)]), TODAY);
    expect(mapped?.exercises.map((e) => e.exerciseId)).toEqual([ids.bench, ids.row]);
  });
});

describe("pullHistory", () => {
  // Seqs well above REREAD, so each read's starting point shows.
  const rows = [synced(101, a), sheet(102, day(1), "Intro", [sheetSet(1, "bench", 1, 70, 8)]), synced(103, b), synced(104, c)];

  test("reads every page, stores what maps, and keeps the cursor at the last seq", async () => {
    const store = await storeWith();
    const { asked, fetchPage } = server(rows, 2);
    expect(await pullHistory(store, fetchPage, TODAY)).toEqual(complete([a, b, c]));
    expect(asked).toEqual([0, 102]);
    expect(await snapshot(store)).toEqual({ history: [a, b, c], synced: new Set([a, b, c].map(sessionKey)), cursor: 104, read: new Set([101, 102, 103, 104]) });
  });

  test("a later run starts REREAD seqs before the cursor, even after the app reopens", async () => {
    const idb = new IDBFactory();
    const first = server(rows.slice(0, 2));
    await pullHistory(await openStore(idb), first.fetchPage, TODAY);
    const later = server(rows);
    expect(await pullHistory(await openStore(idb), later.fetchPage, TODAY)).toEqual(complete([a, b, c]));
    expect(later.asked).toEqual([102 - REREAD]);
  });

  test("a session that commits after a higher seq was read is found by the next read", async () => {
    const late = [synced(105, b)];
    const store = await storeWith();
    await pullHistory(store, server(late).fetchPage, TODAY);
    // Seq 104 was given out first but committed after 105 was read.
    late.unshift(synced(104, a));
    expect(await pullHistory(store, server(late).fetchPage, TODAY)).toEqual(complete([a, b]));
  });

  test("a session one sync's worth of seqs below the cursor that commits late is still found", async () => {
    // Another device's sync of 25 sessions took seqs 125-149 and commits after this device read 150.
    const late = [synced(150, b)];
    const store = await storeWith();
    await pullHistory(store, server(late).fetchPage, TODAY);
    late.unshift(synced(125, a));
    expect(await pullHistory(store, server(late).fetchPage, TODAY)).toEqual(complete([a, b]));
  });

  test("a row stored before is not mapped again, so a different reading of it later adds nothing", async () => {
    const store = await storeWith();
    await pullHistory(store, server([sheet(101, day(1), "A", [sheetSet(1, "bench", 1, 60, 8)])]).fetchPage, TODAY);
    // The same seq read again maps to another session, as it would after a change to the rules.
    const reread = server([sheet(101, day(1), "A", [sheetSet(1, "bench", 1, 62.5, 8)])]);
    expect(await pullHistory(store, reread.fetchPage, TODAY)).toEqual(
      complete([markSheet(session(day(1), "A", [ex(ids.bench, [{ weight: 60, reps: 8, rir: UNKNOWN_RIR }])]))]),
    );
  });

  test("a stored session that reads as ahead after the clock moves back does not hold the read", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(101, { ...a, date: TODAY })]).fetchPage, TODAY);
    expect(await pullHistory(store, server([synced(101, { ...a, date: TODAY })]).fetchPage, day(29))).toEqual(complete([{ ...a, date: TODAY }]));
  });

  test("a session logged here and synced comes back as the same session, and is not stored twice", async () => {
    const store = await storeWith([a, b], [sessionKey(a), sessionKey(b)]);
    expect(await pullHistory(store, server(rows).fetchPage, TODAY)).toEqual(complete([a, b, c]));
  });

  test("a synced session dated today, read back, matches the copy here, is marked synced and is not sent again", async () => {
    const todays = session(TODAY, "B", [ex(ids.squat, same(3, 82.5, 8, 1))]);
    const store = await storeWith([todays]);
    expect(await pullHistory(store, server([synced(1, todays)]).fetchPage, TODAY)).toEqual(complete([todays]));
    expect(await store.loadSyncedKeys()).toEqual(new Set([sessionKey(todays)]));
    expect((await nothingSent(store)).sent).toEqual([]);
  });

  test("a session whose sync reply was lost is marked synced when it comes back, and is not sent again", async () => {
    const store = await storeWith([a]);
    await pullHistory(store, server([synced(1, a)]).fetchPage, TODAY);
    expect(await store.loadHistory()).toEqual([a]);
    expect((await nothingSent(store)).sent).toEqual([]);
  });

  test("no session read from the server is ever sent back, a mapped spreadsheet session included", async () => {
    const store = await storeWith();
    const sheetRows = [sheet(1, day(0), "A", [sheetSet(1, "bench", 1, 60, 8), sheetSet(1, "bench", 2, null, null, { done: false })]), synced(2, b)];
    await pullHistory(store, server(sheetRows).fetchPage, TODAY);
    expect(await store.loadHistory()).toHaveLength(2);
    const { run, sent } = await nothingSent(store);
    expect(sent).toEqual([]);
    expect(run.delivery).toBe("nothing");
  });

  test.each<[string, (after: number) => Promise<PageAnswer | null>, "failed" | "signed-out"]>([
    ["offline", async () => null, "failed"],
    ["a request that rejects", () => Promise.reject(new TypeError("Failed to fetch")), "failed"],
    ["a 404 from a server without the route", async () => ({ status: 404, body: undefined }), "failed"],
    ["a 500", async () => ({ status: 500, body: undefined }), "failed"],
    ["a 401", async () => ({ status: 401, body: undefined }), "signed-out"],
    ["a reply that is not a page", async () => ok({ sessions: "none" }), "failed"],
    ["seqs that do not increase", async () => ok(reply([synced(2, a), synced(2, b)])), "failed"],
    ["a seq at or below the cursor", async (after) => ok(reply([synced(after, a)])), "failed"],
    ["a next that is not the last seq", async () => ok({ sessions: [synced(1, a)], next: 5 }), "failed"],
    ["a next on an empty page", async () => ok({ sessions: [], next: 1 }), "failed"],
  ])("%s leaves the device as it was", async (_, fetchPage, kind) => {
    const store = await storeWith([c], [sessionKey(c)]);
    const before = await snapshot(store);
    expect(await pullHistory(store, fetchPage, TODAY)).toEqual({ kind });
    expect(await snapshot(store)).toEqual(before);
  });

  test("a failure after the first page keeps that page and its cursor, and the next run goes on from it", async () => {
    const store = await storeWith();
    let calls = 0;
    const flaky = (after: number) => (calls++ === 1 ? Promise.resolve(null) : server(rows, 2).fetchPage(after));
    expect(await pullHistory(store, flaky, TODAY)).toEqual({ kind: "partial", history: [a] });
    expect(await store.loadHistoryCursor()).toBe(102);
    const rest = server(rows, 2);
    expect(await pullHistory(store, rest.fetchPage, TODAY)).toEqual(complete([a, b, c]));
    expect(rest.asked).toEqual([102 - REREAD, 102]);
  });

  test("a session dated a day or two ahead holds the cursor before it, and leaves the read partial until its day", async () => {
    const ahead = [synced(101, a), synced(102, { ...b, date: day(31) }), synced(103, c)];
    const store = await storeWith();
    const early = server(ahead);
    expect(await pullHistory(store, early.fetchPage, TODAY)).toEqual({ kind: "partial", history: [a] });
    expect(await store.loadHistoryCursor()).toBe(101);
    const later = server(ahead);
    expect(await pullHistory(store, later.fetchPage, day(31))).toEqual(complete([a, c, { ...b, date: day(31) }]));
    expect(later.asked).toEqual([101 - REREAD]);
  });

  test("a session too big to send whole is skipped and the read moves past it", async () => {
    const store = await storeWith();
    const marker = { seq: 101, date: day(1), label: "A", letter: "A", source: "sync", tags: [], sets: null, tooLarge: true };
    expect(await pullHistory(store, server([marker, synced(102, b)]).fetchPage, TODAY)).toEqual(complete([b]));
    expect(await store.loadHistoryCursor()).toBe(102);
  });

  test("a rejected page records no read seq, and a valid retry imports its rows", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, async () => ok({ sessions: [synced(101, a)], next: 7 }), TODAY)).toEqual({ kind: "failed" });
    expect(await store.loadReadSeqs()).toBeNull();
    expect(await pullHistory(store, server([synced(101, a)]).fetchPage, TODAY)).toEqual(complete([a]));
    expect(await store.loadReadSeqs()).toEqual(new Set([101]));
  });

  test("a session dated far ahead is not recorded as read, so a later read in the window finds it once its day comes", async () => {
    const rows = [synced(101, { ...a, date: day(40) }), synced(102, c)];
    const store = await storeWith();
    expect(await pullHistory(store, server(rows).fetchPage, TODAY)).toEqual(complete([c]));
    expect(await store.loadReadSeqs()).toEqual(new Set([102]));
    expect(await pullHistory(store, server(rows).fetchPage, day(40))).toEqual(complete([c, { ...a, date: day(40) }]));
  });

  test("a device with no record of what it read reads from the start once", async () => {
    const real = await storeWith();
    // As an earlier build left it: a cursor, but no record of the rows read.
    const old = { ...real, loadHistoryCursor: async () => 200, loadReadSeqs: async () => null };
    const first = server([synced(101, a)]);
    await pullHistory(old, first.fetchPage, TODAY);
    expect(first.asked).toEqual([0]);
    const later = server([synced(101, a)]);
    await pullHistory({ ...old, loadReadSeqs: real.loadReadSeqs }, later.fetchPage, TODAY);
    expect(later.asked).toEqual([200 - REREAD]);
  });

  test("a session dated further ahead is left out and the cursor moves past it", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([synced(1, { ...a, date: day(33) }), synced(2, c)]).fetchPage, TODAY)).toEqual(complete([c]));
    expect(await store.loadHistoryCursor()).toBe(2);
  });

  test("a page where nothing maps still moves the cursor", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([sheet(1, day(0), "Intro", [])]).fetchPage, TODAY)).toEqual(complete([]));
    expect(await store.loadHistoryCursor()).toBe(1);
  });
});

describe("a round trip through the server", () => {
  // Same date as c, logged after it, with a weight that is not a whole number.
  const odd = session(day(4), "A", [ex(ids.bench, same(3, 62.5, 8, 2)), ex(ids.bench, [{ weight: 0.1 + 0.2, reps: 20, rir: 10 }])]);

  test("sessions logged here, synced and read back are the same sessions: none is stored twice or sent again", async () => {
    const server = await provisioned();
    const tab = server.browser();
    await register(tab, softAuthenticator());
    const send = async (batch: readonly LoggedSession[]) => (await tab.post("/api/sessions", toBackup(batch, "2026-01-30T12:00:00.000Z"))).status;
    const read = (after: number): Promise<PageAnswer> => tab.get(`/api/sessions?after=${after}`);

    const store = await storeWith([a, b, c, odd]);
    // The server stores c and odd, but their reply is lost: the device does not know they are synced.
    expect(await send([c, odd])).toBe(200);
    await syncPending({ ...store, loadHistory: async () => [a, b] }, send);
    await server.pg.exec(`
      with s as (insert into sessions (source, source_ref, date, label, letter) values ('import_xlsx', 'sheet-1', '${day(6)}', 'B', 'B') returning id)
      insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, weight_basis, reps, rir, done)
      select s.id, 1, 'curl', 'Curl', 1, 40, null, 12, null, true from s`);

    const all = [a, b, c, odd, markSheet(session(day(6), "B", [ex(ids.curl, [{ weight: 40, reps: 12, rir: UNKNOWN_RIR }])]))];
    expect(await pullHistory(store, read, TODAY)).toEqual(complete(all));
    expect((await nothingSent(store)).sent).toEqual([]);
    expect(await pullHistory(store, read, TODAY)).toEqual(complete(all));
  });
});

describe("weights and whole sessions", () => {
  test("a weight sent as numeric text reads back as the same number", () => {
    const row = { ...synced(1, a), sets: synced(1, a).sets.map((set) => ({ ...set, weight: String(set.weight) })) };
    expect(fromServer(row, TODAY)).toEqual(a);
  });

  test("an app session with any set the rules refuse is left out whole; a spreadsheet one loses only that set", () => {
    const broken = (source: string) => {
      const row = synced(1, a);
      return { ...row, source, sets: row.sets.map((set, i) => (i === 0 ? { ...set, weightBasis: "combined" } : set)) };
    };
    expect(fromServer(broken("sync"), TODAY)).toBeNull();
    expect(fromServer(broken("app"), TODAY)).toBeNull();
    expect(fromServer(broken("import_xlsx"), TODAY)?.exercises.flatMap((e) => e.sets)).toHaveLength(a.exercises.flatMap((e) => e.sets).length - 1);
  });
});

describe("spreadsheet sets and app history", () => {
  // Bench's range is 8-10. App history logs 60 kg; a later spreadsheet row says 100 kg.
  const app = session(day(25), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
  const sheetRow = (seq: number) => sheet(seq, day(27), "B", [sheetSet(1, "bench", 1, 100, 8), sheetSet(2, "squat", 1, 80, 8)]);
  const asRead = markSheet(
    session(day(27), "B", [ex(ids.bench, [{ weight: 100, reps: 8, rir: UNKNOWN_RIR }]), ex(ids.squat, [{ weight: 80, reps: 8, rir: UNKNOWN_RIR }])]),
  );
  const engineWeight = (history: readonly LoggedSession[], letter: "A" | "B", id: string) => weightOf(forEngine(history), letter, id);

  test.each<[string, (store: Store) => Promise<unknown>]>([
    ["sheet read first", (store) => pullHistory(store, server([sheetRow(1), synced(2, app)]).fetchPage, TODAY)],
    ["app read first", (store) => pullHistory(store, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY)],
    [
      "sheet read in an earlier run",
      async (store) => {
        await pullHistory(store, server([sheetRow(1)]).fetchPage, TODAY);
        await pullHistory(store, server([sheetRow(1), synced(2, app)]).fetchPage, TODAY);
      },
    ],
  ])("a spreadsheet set never sets the weight of a lift with app history (%s): 60 kg stays 60, not 100", async (_, read) => {
    const store = await storeWith();
    await read(store);
    const history = await store.loadHistory();
    // Stored exactly as read; only the engine's view leaves the bench out of the spreadsheet session.
    expect(history).toEqual([app, asRead]);
    expect(weightOf(history, "A", ids.bench)).toBe(100);
    expect(engineWeight(history, "A", ids.bench)).toBe(60);
    // The squat, with no app history, still seeds its first weight from the spreadsheet.
    expect(engineWeight(history, "B", ids.squat)).toBe(80);
  });

  test("This Week, Up next and Start, through previewDay and todaysStart, prescribe the app weight", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY);
    const history = await store.loadHistory();
    const preview = previewDay(history, fixturePlan, DEFAULT_WEEK, TODAY, "A", [], new Map());
    expect(preview.kind === "ready" && preview.exercises.find((e) => e.exerciseId === ids.bench)?.weight).toBe(60);
    expect(todaysStart(history, fixturePlan, DEFAULT_WEEK, TODAY)).toMatchObject({ kind: "start", letter: "C" });
  });

  test("a workout's last-time values come from what the engine reads", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY);
    const history = await store.loadHistory();
    const workout = startWorkout(prescribeDay(forEngine(history), fixturePlan, TODAY, "A"), fixturePlan);
    expect(upNext(workout, forEngine(history))?.last).toEqual({ weight: 60, reps: 8, rir: 2 });
  });

  test("a pull that only marks a session shown on screen as spreadsheet data reaches the screen", () => {
    const plain = fromServer(sheetRow(2), TODAY)!;
    const phase: Phase = { kind: "week", history: [app, plain] };
    const marked = withPulledHistory(phase, [app, markSheet(plain)]);
    expect(marked).not.toBe(phase);
    expect(marked.kind === "week" && marked.history.map(isFromSheet)).toEqual([false, true]);
  });

  test("a backup keeps its spreadsheet marks through export and import, before any read", async () => {
    const first = await storeWith();
    await pullHistory(first, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY);
    const text = JSON.stringify(toBackup(await first.loadHistory(), "2026-01-30T12:00:00.000Z"));
    const parsed = parseBackup(text, TODAY);
    if (!parsed.ok) throw new Error(parsed.error);
    const restored = withSheetMarks(text, parsed.backup.sessions);
    expect(restored.map(isFromSheet)).toEqual([false, true]);
    expect(engineWeight(restored, "A", ids.bench)).toBe(60);
  });

  test("a lift logged here offline is kept from the spreadsheet at once, before any read", async () => {
    const store = await storeWith();
    await pullHistory(store, server([sheetRow(1)]).fetchPage, TODAY);
    // Logged offline as a rough night, so it is not counted: before the view, the spreadsheet's 100 kg would set the weight.
    await store.finishSession(rough(day(28), "A", [ex(ids.bench, same(3, 60, 8, 2))]));
    expect(engineWeight(await store.loadHistory(), "A", ids.bench)).toBe(60);
  });

  test("the store never changes a spreadsheet session, so its key stays the one the server knows", async () => {
    const store = await storeWith();
    await pullHistory(store, server([sheetRow(1)]).fetchPage, TODAY);
    await store.finishSession(session(day(28), "A", [ex(ids.bench, same(3, 60, 8, 2))]));
    await pullHistory(store, server([sheetRow(1)]).fetchPage, TODAY);
    const history = await store.loadHistory();
    expect(history.filter(isFromSheet)).toEqual([asRead]);
    expect(history.map(sessionKey)).toContain(sessionKey(fromServer(sheetRow(1), TODAY)!));
  });

  test("a backup restored on a new device sends no spreadsheet session, and the read marks the copy", async () => {
    const first = await storeWith();
    await pullHistory(first, server([sheetRow(1), synced(2, app)]).fetchPage, TODAY);
    const backup = parseBackup(JSON.stringify(toBackup(await first.loadHistory(), "2026-01-30T12:00:00.000Z")), TODAY);
    if (!backup.ok) throw new Error(backup.error);
    const restored = await storeWith(backup.backup.sessions);
    await pullHistory(restored, server([sheetRow(1), synced(2, app)]).fetchPage, TODAY);
    expect((await nothingSent(restored)).sent).toEqual([]);
    expect(engineWeight(await restored.loadHistory(), "A", ids.bench)).toBe(60);
  });

  test("a spreadsheet session left with no lift keeps its date and letter, so the rotation does not move", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(1, app), sheet(2, day(27), "B", [sheetSet(1, "bench", 1, 100, 8)])]).fetchPage, TODAY);
    const view = forEngine(await store.loadHistory());
    expect(view.map((s) => [s.letter, s.exercises.length])).toEqual([
      ["A", 1],
      ["B", 0],
    ]);
    expect(nextSession(view, fixturePlan, TODAY).letter).toBe("C");
  });
});

describe("app sessions past the spreadsheet bounds", () => {
  test("a synced session with a very long id, 201 sets or a 1e-301 or 1e301 kg weight reads back onto a new device unchanged", async () => {
    const server = await provisioned();
    const tab = server.browser();
    await register(tab, softAuthenticator());
    const longId = session(day(5), "A", [ex(exerciseId("x".repeat(5000)), same(1, 50, 10, 2)), ex(ids.bench, same(1, 60, 8, 2))]);
    const manySets = session(day(6), "B", [ex(ids.squat, same(201, 80, 8, 2))]);
    const tinyWeight = session(day(7), "C", [ex(ids.rdl, same(1, 1e-301, 6, 3)), ex(ids.curl, same(1, 30, 12, 1)), ex(ids.calf, same(1, 1e301, 10, 2))]);
    expect((await tab.post("/api/sessions", toBackup([longId, manySets, tinyWeight], "2026-01-30T12:00:00.000Z"))).status).toBe(200);

    const fresh = await storeWith();
    const pulled = await pullHistory(fresh, (after) => tab.get(`/api/sessions?after=${after}`), TODAY);
    expect(pulled).toEqual(complete([longId, manySets, tinyWeight]));
    expect((await fresh.loadHistory()).map(sessionKey)).toEqual([longId, manySets, tinyWeight].map(sessionKey));
  });
});

describe("same-date order", () => {
  // Three sessions on one date: A and B from another device, C logged here.
  const A = session(day(10), "A", [ex(ids.bench, same(1, 60, 8, 2))]);
  const B = session(day(10), "B", [ex(ids.squat, same(1, 80, 8, 2))]);
  const C = session(day(10), "C", [ex(ids.rdl, same(1, 100, 6, 2))]);

  test("sessions read from the server go before one only this device has, so both devices pick the same next letter", async () => {
    const here = await storeWith([C]);
    await pullHistory(here, server([synced(1, A), synced(2, B)]).fetchPage, TODAY);
    expect(await here.loadHistory()).toEqual([A, B, C]);
    // Once sent, C is seq 3 on the server, and a fresh device reads the same order.
    const fresh = await storeWith();
    await pullHistory(fresh, server([synced(1, A), synced(2, B), synced(3, C)]).fetchPage, TODAY);
    expect(await fresh.loadHistory()).toEqual(await here.loadHistory());
    expect(nextSession(await here.loadHistory(), fixturePlan, TODAY).letter).toBe(nextSession(await fresh.loadHistory(), fixturePlan, TODAY).letter);
    expect(nextSession(await here.loadHistory(), fixturePlan, TODAY).letter).toBe("A");
  });

  test("a session the server already has keeps its place before ones read after it", async () => {
    const here = await storeWith([C], [sessionKey(C)]);
    await pullHistory(here, server([synced(1, C), synced(2, A), synced(3, B)]).fetchPage, TODAY);
    expect(await here.loadHistory()).toEqual([C, A, B]);
  });

  test("a session stored here and read back takes its seq place, so a push race ends in the server's order", async () => {
    // This device sent B after another device sent A, so the server holds A as seq 1 and B as seq 2.
    const here = await storeWith([B], [sessionKey(B)]);
    await pullHistory(here, server([synced(1, A), synced(2, B)]).fetchPage, TODAY);
    expect(await here.loadHistory()).toEqual([A, B]);
  });

  test("a session whose sync reply was lost takes its seq place once read back", async () => {
    const here = await storeWith([B]);
    await pullHistory(here, server([synced(1, A), synced(2, B)]).fetchPage, TODAY);
    expect(await here.loadHistory()).toEqual([A, B]);
  });

  test("a session sent from here but not read back yet goes after sessions read from the server", async () => {
    const here = await storeWith([B], [sessionKey(B)]);
    await pullHistory(here, server([synced(1, A)]).fetchPage, TODAY);
    expect(await here.loadHistory()).toEqual([A, B]);
  });

  test("when two server rows map to one session, the lowest seq places it, whatever order the pages arrive in", async () => {
    const inOrder = await storeWith();
    const page = (cursor: number, ...rows: [LoggedSession, number][]) => ({
      fetched: rows.map(([session, seq]) => ({ session, seq, sheet: false })),
      read: rows.map(([, seq]) => seq),
      cursor,
    });
    await inOrder.addFetched(page(4, [A, 3], [B, 4]));
    await inOrder.addFetched(page(9, [A, 9]));
    // Another tab's stale page lands last here.
    const stale = await storeWith();
    await stale.addFetched(page(9, [B, 4], [A, 9]));
    await stale.addFetched(page(4, [A, 3]));
    expect(await inOrder.loadHistory()).toEqual([A, B]);
    expect(await stale.loadHistory()).toEqual([A, B]);
  });

  test("the order lasts across reopening and later reads", async () => {
    const idb = new IDBFactory();
    const first = await openStore(idb);
    await first.addSessions([C]);
    await pullHistory(first, server([synced(1, A)]).fetchPage, TODAY);
    await pullHistory(await openStore(idb), server([synced(1, A), synced(2, B)]).fetchPage, TODAY);
    expect(await (await openStore(idb)).loadHistory()).toEqual([A, B, C]);
  });
});

describe("addFetched", () => {
  test("never moves the cursor back", async () => {
    const store = await storeWith();
    await store.addFetched({ fetched: [{ session: a, seq: 9, sheet: false }], read: [9], cursor: 9 });
    await store.addFetched({ fetched: [{ session: b, seq: 4, sheet: false }], read: [4], cursor: 4 });
    expect(await snapshot(store)).toEqual({ history: [a, b], synced: new Set([a, b].map(sessionKey)), cursor: 9, read: new Set([9, 4]) });
  });
});

describe("syncRunner with history", () => {
  const signedIn = (): Auth => ({ kind: "signed-in" });

  const runner = (store: Store, auth: () => Auth, fetchPage: (after: number) => Promise<PageAnswer>, status = 200) => {
    const events: string[] = [];
    const pulled: (readonly LoggedSession[])[] = [];
    const run = syncRunner({
      now: () => ({ store, auth: auth(), online: true }),
      send: async (sessions) => {
        events.push(`send ${sessions.length}`);
        return status;
      },
      fetchPage: async (after) => {
        events.push(`fetch ${after}`);
        return fetchPage(after);
      },
      learn: () => undefined,
      pulled: (history) => void pulled.push(history),
      onSignedOut: () => void events.push("signed out"),
    });
    return { run, events, pulled };
  };

  test("a run reads what is new, then sends what is pending, and the next run asks only after the cursor", async () => {
    const store = await storeWith([a]);
    const sync = runner(store, signedIn, server([synced(101, b)]).fetchPage);
    await sync.run();
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "send 1", `fetch ${101 - REREAD}`]);
    expect(sync.pulled).toEqual([
      [a, b],
      [a, b],
    ]);
  });

  test("a session the server has is read before the send, so it is not sent even when its key was never marked here", async () => {
    const store = await storeWith([a]);
    const sync = runner(store, signedIn, server([synced(1, a)]).fetchPage);
    await sync.run();
    expect(sync.events).toEqual(["fetch 0"]);
  });

  test("a spreadsheet session that reached another device through a backup is not sent from there", async () => {
    const rows = [sheet(1, day(0), "A", [sheetSet(1, "bench", 1, 60, 8)])];
    const first = await storeWith();
    await pullHistory(first, server(rows).fetchPage, TODAY);
    const backup = parseBackup(JSON.stringify(toBackup(await first.loadHistory(), "2026-01-30T12:00:00.000Z")), TODAY);
    if (!backup.ok) throw new Error(backup.error);
    const second = await storeWith(backup.backup.sessions);
    const sync = runner(second, signedIn, server(rows).fetchPage);
    await sync.run();
    expect(sync.events).toEqual(["fetch 0"]);
    // The backup's copy has the key the server knows, so the read marks it as spreadsheet data and it is never sent.
    expect(await second.loadHistory()).toEqual(backup.backup.sessions.map(markSheet));
  });

  test("signed out, nothing is read", async () => {
    const store = await storeWith();
    const sync = runner(store, () => ({ kind: "signed-out", registered: true }), server([synced(1, a)]).fetchPage);
    await sync.run();
    expect(sync.events).toEqual([]);
    expect(await store.loadHistory()).toEqual([]);
  });

  test("a read held at a session ahead of today sends nothing, so a copy of a session after it is not sent", async () => {
    // The runner reads the device's date. seq 1 is dated tomorrow; seq 2 is a spreadsheet session from yesterday that this
    // device holds from a backup.
    const now = today();
    const sheetRow = sheet(2, plusDays(now, -1), "A", [sheetSet(1, "bench", 1, 60, 8)]);
    const copy = fromServer(sheetRow, now)!;
    const store = await storeWith([copy]);
    const sync = runner(store, signedIn, server([synced(1, { ...b, date: plusDays(now, 1) }), sheetRow]).fetchPage);
    await sync.run();
    expect(sync.events).toEqual(["fetch 0"]);
    expect(await store.loadHistoryCursor()).toBe(0);
  });

  test("with one session a page, each run gets further, so a long history ends in a complete read and a send", async () => {
    const store = await storeWith([c]);
    const rows = Array.from({ length: 130 }, (_, i) => synced(i + 1, session(day(0), "A", [ex(ids.bench, same(1, 40 + i, 8, 2))])));
    const sync = runner(store, signedIn, server(rows, 1).fetchPage);
    await sync.run();
    expect(sync.events).not.toContain("send 1");
    expect(await store.loadHistoryCursor()).toBe(100);
    await sync.run();
    expect(sync.events.at(-1)).toBe("send 1");
    expect(await store.loadHistoryCursor()).toBe(130);
  });

  test("a 401 on send signs out", async () => {
    const store = await storeWith([a]);
    const auth = signedIn();
    const sync = runner(store, () => auth, server([]).fetchPage, 401);
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "send 1", "signed out"]);
    expect(await store.loadHistory()).toEqual([a]);
  });

  test("a 401 on the read signs out and sends nothing", async () => {
    const store = await storeWith([a]);
    const auth = signedIn();
    const sync = runner(
      store,
      () => auth,
      async () => ({ status: 401, body: undefined }),
    );
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "signed out"]);
  });

  test.each<[string, (after: number) => Promise<PageAnswer>]>([
    ["fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["is a 404, as from a server without the route", async () => ({ status: 404, body: undefined })],
    ["is a 500", async () => ({ status: 500, body: undefined })],
  ])("a read that %s sends nothing, and the next trigger reads and sends", async (_, broken) => {
    const store = await storeWith([a]);
    let fetchPage = broken;
    const sync = runner(store, signedIn, (after) => fetchPage(after));
    await sync.run();
    expect(sync.events).toEqual(["fetch 0"]);
    expect(sync.pulled).toEqual([]);
    fetchPage = server([]).fetchPage;
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "fetch 0", "send 1"]);
  });

  test("a read that stops after a page keeps that page and sends nothing until a read completes", async () => {
    const store = await storeWith([c]);
    const rows = [synced(101, a), synced(102, b)];
    let calls = 0;
    const sync = runner(store, signedIn, (after) => (calls++ === 1 ? Promise.reject(new TypeError("Failed to fetch")) : server(rows, 1).fetchPage(after)));
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "fetch 101"]);
    expect(sync.pulled).toEqual([[a, c]]);
    await sync.run();
    expect(sync.events).toEqual(["fetch 0", "fetch 101", `fetch ${101 - REREAD}`, "fetch 101", "send 1"]);
  });
});

describe("mergePulled", () => {
  test("a finished session the store read missed is kept with history pulled during the workout", () => {
    const finished = session(day(6), "A", [ex(ids.bench, same(1, 62.5, 8, 2))]);
    // Pulled [a, b] during the workout; finishing committed but its history read failed, leaving [finished] on screen.
    expect(historyWithSession(mergePulled([], [a, b]), finished)).toEqual([a, b, finished]);
    expect(mergePulled([finished], [a, b])).toEqual([a, b, finished]);
  });

  test("the same sessions in the same order give back the history shown", () => {
    const shown = [a, b];
    expect(mergePulled(shown, [a, b])).toBe(shown);
  });
});

describe("withPulledHistory", () => {
  const history = [a, b, c];
  const workout = startWorkout(nextSession([], fixturePlan, TODAY), fixturePlan);

  test.each<[string, Phase, Phase]>([
    ["This Week", { kind: "week", history: [a] }, { kind: "week", history }],
    ["the finished screen", { kind: "finished", history: [a], session: a }, { kind: "finished", history, session: a }],
  ])("%s shows the pulled history", (_, phase, shown) => {
    expect(withPulledHistory(phase, history)).toEqual(shown);
  });

  test("a workout in progress keeps the history and the prescription it started with", () => {
    const active: Phase = { kind: "active", history: [], workout };
    expect(withPulledHistory(active, history)).toBe(active);
  });

  test.each<[string, Phase]>([
    ["loading", { kind: "loading" }],
    ["failed", { kind: "failed", message: "no storage" }],
    ["the same history", { kind: "week", history }],
    ["an older read that lacks a session on screen", { kind: "week", history: [...history, session(day(6), "A", [ex(ids.bench, same(1, 65, 8, 2))])] }],
  ])("%s is left as it is", (_, phase) => {
    expect(withPulledHistory(phase, [...history])).toBe(phase);
  });

  test("a read that only changes the order shows the new order", () => {
    const phase: Phase = { kind: "week", history: [b, a] };
    expect(withPulledHistory(phase, [a, b])).toEqual({ kind: "week", history: [a, b] });
  });

  test("a session on screen that the read lacks is kept after the read's history", () => {
    const finished = session(day(6), "A", [ex(ids.bench, same(1, 62.5, 8, 2))]);
    const phase: Phase = { kind: "finished", history: [finished], session: finished };
    expect(withPulledHistory(phase, [a, b])).toEqual({ kind: "finished", history: [a, b, finished], session: finished });
  });
});

describe("fetchHistoryPage", () => {
  test("asks for 50 sessions a page", async () => {
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ sessions: [], next: null }), { status: 200 });
    }) as typeof fetch;
    try {
      expect(await fetchHistoryPage(7)).toEqual({ status: 200, body: { sessions: [], next: null } });
    } finally {
      globalThis.fetch = real;
    }
    expect(asked).toEqual(["/api/sessions?after=7&limit=50"]);
  });
});

import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { sessionKey, toBackup } from "../../src/app/backup.ts";
import { fromKey, pullHistory, REREAD, type PageAnswer, type Pull } from "../../src/app/history-sync.ts";
import { fetchHistoryPage, type Auth } from "../../src/app/server.ts";
import { openStore, type Store } from "../../src/app/storage.ts";
import { syncPending, syncRunner } from "../../src/app/sync.ts";
import { historyWithSession, mergePulled, startPhase, withPulledHistory, withSheets, type Phase } from "../../src/app/ui/useSession.ts";
import { sheetSeed, type SheetSession } from "../../src/app/spreadsheet.ts";
import type { ActivePlan } from "../../src/app/trainer-plan.ts";
import { today } from "../../src/app/today.ts";
import { logSet, startWorkout } from "../../src/app/workout.ts";
import { previewDay } from "../../src/app/preview.ts";
import { nextSession, prescribeDay } from "../../src/engine/index.ts";
import { calendarDate } from "../../src/engine/dates.ts";
import { exerciseId, type LoggedSession } from "../../src/engine/types.ts";
import { DEFAULT_WEEK, plusDays, weekSlots } from "../../src/plan/week.ts";
import { day, ex, rough, same, session } from "../fixtures/history.ts";
import { fixturePlan, ids } from "../fixtures/plan.ts";
import { reply, sheet, synced } from "../fixtures/server-history.ts";
import { softAuthenticator } from "../server/authenticator.ts";
import { provisioned, register } from "../server/harness.ts";

const TODAY = day(30);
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

/** A key as sessionKey() writes it, from its parts, so a test can put a wrong value in one. */
const keyOf = (date: unknown, letter: unknown, exercises: unknown, tags: unknown = []) => JSON.stringify([date, letter, exercises, tags]);

describe("fromKey", () => {
  test("a client key decodes to the session it was made from", () => {
    for (const s of [
      a,
      b,
      c,
      {
        ...a,
        exercises: [
          ex(ids.bench, [
            { weight: 1e-301, reps: 8, rir: 2 },
            { weight: 0.1 + 0.2, reps: 9, rir: 10 },
          ]),
        ],
      },
    ]) {
      const back = fromKey(sessionKey(s));
      expect(back).toEqual(s);
      expect(back && sessionKey(back)).toBe(sessionKey(s));
    }
  });

  test("an exercise id the plan does not hold is kept, and never prescribed from", () => {
    const back = fromKey(sessionKey(session(day(0), "A", [ex(exerciseId("goblet-squat"), same(1, 24, 10, 2)), ex(ids.bench, same(1, 60, 8, 2))])));
    expect(back?.exercises.map((e) => e.exerciseId)).toEqual([exerciseId("goblet-squat"), ids.bench]);
    expect(prescribeDay([back!], fixturePlan, day(2), "A").exercises.map((e) => e.exerciseId)).not.toContain("goblet-squat");
  });

  test.each<[string, string]>([
    ["not JSON", "not json"],
    ["not a list", JSON.stringify({ date: day(0) })],
    ["the wrong length", JSON.stringify([day(0), "A", []])],
    ["no real date", keyOf("2026-02-30", "A", [["bench", [[60, 8, 2]]]])],
    ["no rotation letter", keyOf(day(0), "D", [["bench", [[60, 8, 2]]]])],
    ["no exercises", keyOf(day(0), "A", [])],
    ["an exercise with no sets", keyOf(day(0), "A", [["bench", []]])],
    ["an empty exercise id", keyOf(day(0), "A", [["", [[60, 8, 2]]]])],
    ["a weight of 0", keyOf(day(0), "A", [["bench", [[0, 8, 2]]]])],
    ["a weight that is not a number", keyOf(day(0), "A", [["bench", [["60", 8, 2]]]])],
    ["negative reps", keyOf(day(0), "A", [["bench", [[60, -1, 2]]]])],
    ["fractional reps", keyOf(day(0), "A", [["bench", [[60, 8.5, 2]]]])],
    ["no RIR", keyOf(day(0), "A", [["bench", [[60, 8]]]])],
    ["an RIR above 10", keyOf(day(0), "A", [["bench", [[60, 8, 11]]]])],
    ["an unknown tag", keyOf(day(0), "A", [["bench", [[60, 8, 2]]]], ["late"])],
    ["a form sessionKey would not write", ` ${keyOf(day(0), "A", [["bench", [[60, 8, 2]]]])}`],
  ])("a key with %s is left out whole", (_, key) => {
    expect(fromKey(key)).toBeNull();
  });

  test("a key nested too deep to write back is left out, never thrown", () => {
    const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;
    expect(fromKey(keyOf(day(0), "A", [["bench", [[60, 8, 2]]]]).replace("60", deep))).toBeNull();
  });
});

describe("pullHistory", () => {
  // Seqs well above REREAD, so each read's starting point shows.
  const rows = [synced(101, a), sheet(102), synced(103, b), synced(104, c)];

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

  test("a row read before is not mapped again, so a different reading of it later adds nothing", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(101, a)]).fetchPage, TODAY);
    // The same seq read again maps to another session, as it would after a change to the rules.
    expect(await pullHistory(store, server([synced(101, b)]).fetchPage, TODAY)).toEqual(complete([a]));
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

  test("no session read from the server is ever sent back", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(1, a), synced(2, b)]).fetchPage, TODAY);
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
    expect(await pullHistory(store, flaky, TODAY)).toEqual({ kind: "partial", history: [a], failed: true });
    expect(await store.loadHistoryCursor()).toBe(102);
    const rest = server(rows, 2);
    expect(await pullHistory(store, rest.fetchPage, TODAY)).toEqual(complete([a, b, c]));
    expect(rest.asked).toEqual([102 - REREAD, 102]);
  });

  test("a session dated a day or two ahead holds the cursor before it, and leaves the read partial until its day", async () => {
    const ahead = [synced(101, a), synced(102, { ...b, date: day(31) }), synced(103, c)];
    const store = await storeWith();
    const early = server(ahead);
    expect(await pullHistory(store, early.fetchPage, TODAY)).toEqual({ kind: "partial", history: [a], failed: false });
    expect(await store.loadHistoryCursor()).toBe(101);
    const later = server(ahead);
    expect(await pullHistory(store, later.fetchPage, day(31))).toEqual(complete([a, c, { ...b, date: day(31) }]));
    expect(later.asked).toEqual([101 - REREAD]);
  });

  test("an app row with no key is read past, and the read moves on", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([{ seq: 101, source: "sync", key: null }, synced(102, b)]).fetchPage, TODAY)).toEqual(complete([b]));
    expect(await snapshot(store)).toEqual({ history: [b], synced: new Set([sessionKey(b)]), cursor: 102, read: new Set([101, 102]) });
  });

  test("a rejected page records no read seq, and a valid retry imports its rows", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, async () => ok({ sessions: [synced(101, a)], next: 7 }), TODAY)).toEqual({ kind: "failed" });
    expect(await store.loadReadSeqs()).toEqual(new Set());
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

  test("a session dated further ahead is left out and the cursor moves past it", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([synced(1, { ...a, date: day(33) }), synced(2, c)]).fetchPage, TODAY)).toEqual(complete([c]));
    expect(await store.loadHistoryCursor()).toBe(2);
  });

  test("a page where nothing maps still moves the cursor", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([sheet(1)]).fetchPage, TODAY)).toEqual(complete([]));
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

    // The spreadsheet row is read past and never stored.
    const all = [a, b, c, odd];
    expect(await pullHistory(store, read, TODAY)).toEqual(complete(all));
    expect((await nothingSent(store)).sent).toEqual([]);
    expect(await pullHistory(store, read, TODAY)).toEqual(complete(all));
  });
});

describe("app sources", () => {
  test("a row from any app source is read by its key; one with a key that does not decode is read past but not recorded as read", async () => {
    const store = await storeWith();
    const rows = [
      { ...synced(1, a), source: "app" },
      { ...synced(2, b), source: "import" },
      { seq: 3, source: "sync", key: JSON.parse(keyOf(day(4), "C", [["rdl", [[100, 6, 11]]]])) },
    ];
    expect(await pullHistory(store, server(rows).fetchPage, TODAY)).toEqual(complete([a, b]));
    expect(await store.loadReadSeqs()).toEqual(new Set([1, 2]));
  });
});

describe("spreadsheet rows", () => {
  // Bench's range is 8-10. App history logs 60 kg; a later spreadsheet row says 100 kg and logs a squat.
  const app = session(day(25), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
  // A spreadsheet row that even carries a valid key, so only its source keeps it out.
  const sheetRow = (seq: number) => ({
    ...synced(seq, session(day(27), "B", [ex(ids.bench, same(1, 100, 8, 2)), ex(ids.squat, same(1, 80, 8, 2))])),
    source: "import_xlsx",
  });

  test("a spreadsheet row is read past: the cursor moves, nothing is stored and nothing is sent", async () => {
    const store = await storeWith();
    expect(await pullHistory(store, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY)).toEqual(complete([app]));
    expect(await snapshot(store)).toEqual({ history: [app], synced: new Set([sessionKey(app)]), cursor: 2, read: new Set([1, 2]) });
    expect((await nothingSent(store)).sent).toEqual([]);
  });

  test("a spreadsheet row changes no prescription: the app's 60 kg stays, and a lift only the spreadsheet logs has no weight", async () => {
    const store = await storeWith();
    await pullHistory(store, server([synced(1, app), sheetRow(2)]).fetchPage, TODAY);
    const preview = previewDay(await store.loadHistory(), fixturePlan, DEFAULT_WEEK, TODAY, "A", [], new Map());
    expect(preview.kind === "ready" && preview.exercises.find((e) => e.exerciseId === ids.bench)?.weight).toBe(60);
    expect(weightOf(await store.loadHistory(), "B", ids.squat)).toBeNull();
  });

  test("a spreadsheet row dated a day ahead does not hold the read", async () => {
    const store = await storeWith();
    const ahead = { ...synced(1, session(day(31), "A", [ex(ids.bench, same(1, 100, 8, 2))])), source: "import_xlsx" };
    expect(await pullHistory(store, server([ahead, synced(2, app)]).fetchPage, TODAY)).toEqual(complete([app]));
    expect(await store.loadReadSeqs()).toEqual(new Set([1, 2]));
  });
});

describe("unusual app sessions", () => {
  test("a session over the page budget, and a 5000-character id with 200 sets, read onto a new device with the same sessionKey", async () => {
    const server = await provisioned();
    const tab = server.browser();
    await register(tab, softAuthenticator());
    const overBudget = session(day(5), "A", [ex(exerciseId("x".repeat(1_100_000)), same(1, 60, 8, 2))]);
    const longAndMany = session(day(6), "B", [ex(exerciseId("y".repeat(5000)), same(200, 50, 10, 2)), ex(ids.bench, same(1, 60, 8, 2))]);
    expect((await tab.post("/api/sessions", toBackup([overBudget, longAndMany, c], "2026-01-30T12:00:00.000Z"))).status).toBe(200);

    const fresh = await storeWith();
    const asked: number[] = [];
    const pulled = await pullHistory(
      fresh,
      (after) => {
        asked.push(after);
        return tab.get(`/api/sessions?after=${after}`);
      },
      TODAY,
    );
    expect(pulled).toEqual(complete([c, overBudget, longAndMany]));
    expect((await fresh.loadHistory()).map(sessionKey).sort()).toEqual([overBudget, longAndMany, c].map(sessionKey).sort());
    // The over-budget key came alone on the first page.
    expect(asked).toEqual([0, 1]);
  });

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
      fetched: rows.map(([session, seq]) => ({ session, seq })),
      read: rows.map(([, seq]) => seq),
      retry: [],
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
    await store.addFetched({ fetched: [{ session: a, seq: 9 }], read: [9], retry: [], cursor: 9 });
    await store.addFetched({ fetched: [{ session: b, seq: 4 }], read: [4], retry: [], cursor: 4 });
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
      status: () => undefined,
      clock: () => 0,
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

  test("signed out, nothing is read", async () => {
    const store = await storeWith();
    const sync = runner(store, () => ({ kind: "signed-out", registered: true }), server([synced(1, a)]).fetchPage);
    await sync.run();
    expect(sync.events).toEqual([]);
    expect(await store.loadHistory()).toEqual([]);
  });

  test("a read held at a session ahead of today sends nothing, so a copy of a session after it is not sent", async () => {
    // The runner reads the device's date. seq 1 is dated tomorrow; seq 2 is yesterday's session, which the server stored but
    // whose reply this device never got.
    const now = today();
    const yesterday = { ...a, date: plusDays(now, -1) };
    const store = await storeWith([yesterday]);
    const sync = runner(store, signedIn, server([synced(1, { ...b, date: plusDays(now, 1) }), synced(2, yesterday)]).fetchPage);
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
    ["the finished screen", { kind: "finished", finishedAt: 1000, history: [a], session: a }, { kind: "finished", finishedAt: 1000, history, session: a }],
  ])("%s shows the pulled history", (_, phase, shown) => {
    expect(withPulledHistory(phase, history)).toEqual(shown);
  });

  test("a workout with a set logged keeps the history, the prescription and every set it has", () => {
    const active: Phase = { kind: "active", history: [], workout: logSet(workout, { weight: 40, reps: 8, rir: 2 }) };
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
    const phase: Phase = { kind: "finished", finishedAt: 1000, history: [finished], session: finished };
    expect(withPulledHistory(phase, [a, b])).toEqual({ kind: "finished", finishedAt: 1000, history: [a, b, finished], session: finished });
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

describe("a device that skipped history it could not read (2026-12-14)", () => {
  const sunday = calendarDate("2026-12-13");
  const monday = calendarDate("2026-12-14");
  const sessionA = session(calendarDate("2026-12-06"), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
  const sessionB = session(sunday, "B", [ex(ids.squat, same(3, 80, 8, 2))]);
  const sheets = Array.from({ length: 18 }, (_, i) => sheet(i + 1));
  const server19and20 = [...sheets, synced(19, sessionA), synced(20, sessionB)];
  const localOnlyC = session(calendarDate("2026-12-14"), "C", [ex(ids.rdl, same(1, 100, 6, 2))]);

  test("a key that does not decode is read again by a later run and stored once it decodes", async () => {
    const store = await storeWith();
    const unreadable = { seq: 19, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    expect(await pullHistory(store, server([...sheets, unreadable]).fetchPage, monday)).toEqual(complete([]));
    expect(await pullHistory(store, server(server19and20).fetchPage, monday)).toEqual(complete([sessionA, sessionB]));
  });

  test("a key that does not decode stays readable after more than REREAD seqs follow it", async () => {
    const store = await storeWith();
    const unreadable = { seq: 19, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    const later = Array.from({ length: REREAD + 10 }, (_, i) => sheet(20 + i));
    expect(await pullHistory(store, server([...sheets, unreadable, ...later]).fetchPage, monday)).toEqual(complete([]));
    expect(await pullHistory(store, server([...sheets, synced(19, sessionA), ...later]).fetchPage, monday)).toEqual(complete([sessionA]));
  });

  test("a device whose read seqs hold a seq that stored nothing gets seq 19 and seq 20 on its next pull", async () => {
    const idb = new IDBFactory();
    // What an earlier app left in IndexedDB: seqs 1-19 recorded as read with nothing stored for seq 19, and the cursor at 19.
    const open = idb.open("bend", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("sessions", { autoIncrement: true });
      const state = open.result.createObjectStore("state");
      state.put(
        Array.from({ length: 19 }, (_, i) => i + 1),
        "readSeqs",
      );
      state.put(19, "historyCursor");
    };
    await new Promise((resolve) => (open.onsuccess = resolve));
    open.result.close();
    expect(await pullHistory(await openStore(idb), server(server19and20).fetchPage, monday)).toEqual(complete([sessionA, sessionB]));
    // The repair runs once: reopening and pulling again changes nothing.
    const again = await openStore(idb);
    expect(await pullHistory(again, server(server19and20).fetchPage, monday)).toEqual(complete([sessionA, sessionB]));
    expect(await again.loadReadSeqs()).toEqual(new Set(Array.from({ length: 20 }, (_, i) => i + 1)));
  });

  test("a key that does not decode is read again even when the cursor is already more than REREAD seqs past it", async () => {
    const store = await storeWith();
    const unreadable = { seq: 19, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    const later = Array.from({ length: REREAD + 30 }, (_, i) => sheet(20 + i));
    await pullHistory(store, server([...sheets, unreadable]).fetchPage, monday);
    // The cursor moves on past it, far beyond the re-read window.
    expect(await pullHistory(store, server([...sheets, unreadable, ...later]).fetchPage, monday)).toEqual(complete([]));
    expect(await store.loadHistoryCursor()).toBe(19 + REREAD + 30);
    const fixed = server([...sheets, synced(19, sessionA), ...later]);
    expect(await pullHistory(store, fixed.fetchPage, monday)).toEqual(complete([sessionA]));
    // Read again from its own seq first, then from the cursor less REREAD as always.
    expect(fixed.asked).toEqual([18, 19 + 30]);
  });

  test("a key that never decodes keeps every read complete, and costs each run one page read from it", async () => {
    const store = await storeWith();
    const unreadable = { seq: 19, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    const later = Array.from({ length: REREAD + 30 }, (_, i) => sheet(20 + i));
    const rows = server([...sheets, unreadable, ...later, synced(100, sessionB)]);
    for (let run = 0; run < 3; run++) expect(await pullHistory(store, rows.fetchPage, monday)).toEqual(complete([sessionB]));
    expect(rows.asked).toEqual([0, 18, 100 - REREAD, 18, 100 - REREAD]);
    expect(await store.loadHistoryCursor()).toBe(100);
  });

  test("a device whose cursor is far past a seq that stored nothing gets that session on its next pull", async () => {
    const idb = new IDBFactory();
    // An earlier app read seqs 1-100, stored nothing for seq 19, and left the cursor at 100.
    const open = idb.open("bend", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("sessions", { autoIncrement: true });
      const state = open.result.createObjectStore("state");
      state.put(
        Array.from({ length: 100 }, (_, i) => i + 1),
        "readSeqs",
      );
      state.put(100, "historyCursor");
    };
    await new Promise((resolve) => (open.onsuccess = resolve));
    open.result.close();
    const rows = [...sheets, synced(19, sessionA), ...Array.from({ length: 80 }, (_, i) => sheet(20 + i)), synced(100, sessionB)];
    // Seq 100 stored nothing on that device either, so both come back.
    expect(await pullHistory(await openStore(idb), server(rows).fetchPage, monday)).toEqual(complete([sessionA, sessionB]));
  });

  test("a key that never decodes at seq 1, with more history after it than one run reads, still lets reads complete and send", async () => {
    const store = await storeWith([localOnlyC]);
    const unreadable = { seq: 1, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    const later = Array.from({ length: 6000 }, (_, i) => sheet(2 + i));
    const rows = server([unreadable, ...later, synced(6002, sessionB)], 50);
    // The first run stops at its page cap; the next goes on from its cursor, not from the row that never decodes.
    expect((await pullHistory(store, rows.fetchPage, monday)).kind).toBe("partial");
    expect(await pullHistory(store, rows.fetchPage, monday)).toEqual(complete([sessionB, localOnlyC]));
    expect((await nothingSent(store)).sent).toEqual([[localOnlyC]]);
  });

  test("rows to read again that never decode, spaced a page apart, do not keep a later one from being read", async () => {
    const store = await storeWith();
    const target = session(calendarDate("2026-12-01"), "A", [ex(ids.bench, same(1, 60, 8, 2))]);
    const handWritten = [1, 100, 200];
    const rows = Array.from({ length: 400 }, (_, i) =>
      handWritten.includes(i + 1) ? { seq: i + 1, source: "sync", key: "hand-written" } : i + 1 === 300 ? synced(300, target) : sheet(i + 1),
    );
    // An earlier run read every row and kept 1, 100, 200 and 300 (written by a newer app) to read again.
    await store.addFetched({
      fetched: [],
      read: rows.map((r) => r.seq).filter((seq) => ![...handWritten, 300].includes(seq)),
      retry: [...handWritten, 300],
      cursor: 400,
    });
    const { fetchPage } = server(rows, 50);
    await pullHistory(store, fetchPage, monday);
    expect(await pullHistory(store, fetchPage, monday)).toEqual(complete([target]));
    expect(await store.loadRetrySeqs()).toEqual(new Set(handWritten));
  });

  test("a row to read again is still read when an older app in another tab records it as read after the repair", async () => {
    const idb = new IDBFactory();
    const store = await openStore(idb);
    const unreadable = { seq: 19, source: "sync", key: [...JSON.parse(sessionKey(sessionA)).slice(0, 3), "not tags"] };
    await pullHistory(store, server([...sheets, unreadable]).fetchPage, monday);
    // An older app's tab reads the same row and records it as read, as it did before this fix.
    const open = idb.open("bend", 1);
    await new Promise((resolve) => (open.onsuccess = resolve));
    const tx = open.result.transaction("state", "readwrite");
    tx.objectStore("state").put(
      Array.from({ length: 19 }, (_, i) => i + 1),
      "readSeqs",
    );
    await new Promise((resolve) => (tx.oncomplete = resolve));
    open.result.close();
    expect(await pullHistory(store, server(server19and20).fetchPage, monday)).toEqual(complete([sessionA, sessionB]));
  });

  test("after A on 2026-12-06 and B on 2026-12-13, with the spreadsheet rows on the server, the next session is C", async () => {
    const store = await storeWith();
    const pulled = await pullHistory(store, server(server19and20).fetchPage, monday);
    expect(pulled).toEqual(complete([sessionA, sessionB]));
    const history = await store.loadHistory();
    expect(nextSession(history, fixturePlan, monday).letter).toBe("C");
    expect(weekSlots(history, DEFAULT_WEEK, monday)).toEqual([
      { status: "done", letter: "B", date: sunday },
      { status: "next", letter: "C" },
      { status: "open", letter: "A" },
    ]);
  });

  test("a session only this device has survives the pull, and its server copy is stored once", async () => {
    const localOnly = session(calendarDate("2026-12-10"), "B", [ex(ids.row, same(2, 50, 12, 1))]);
    const store = await storeWith([sessionA, localOnly]);
    expect(await pullHistory(store, server(server19and20).fetchPage, monday)).toEqual(complete([sessionA, localOnly, sessionB]));
  });

  test("a workout started as A before the read landed, with nothing logged, becomes C once the read lands", () => {
    const stale = startWorkout(nextSession([], fixturePlan, today()), fixturePlan, 1000);
    const phase = withPulledHistory({ kind: "active", history: [], workout: stale }, [sessionA, sessionB]);
    expect(phase.kind === "active" && phase.workout.startedAt).toBe(1000);
    expect(phase.kind === "active" && phase.workout.prescription.letter).toBe("C");
    expect(phase.kind === "active" && phase.history).toEqual([sessionA, sessionB]);
    const { startedAt: _, ...legacy } = stale;
    const resumed = withPulledHistory({ kind: "active", history: [], workout: legacy }, [sessionA, sessionB]);
    expect(resumed.kind === "active" && resumed.workout.startedAt).toBeUndefined();
  });

  test("a workout with nothing changed is prescribed again when history keeps its session next but changes its weights", () => {
    const c = startWorkout(nextSession([sessionA, sessionB], fixturePlan, today()), fixturePlan);
    expect(c.prescription.exercises.find((e) => e.exerciseId === ids.rdl)?.weight).toBeNull();
    // An older C, read late, logs RDL: C is still next, now with a weight.
    const olderC = session(calendarDate("2026-12-01"), "C", [ex(ids.rdl, same(1, 90, 6, 2))]);
    const phase = withPulledHistory({ kind: "active", history: [sessionA, sessionB], workout: c }, [olderC, sessionA, sessionB]);
    expect(phase.kind === "active" && phase.workout.prescription.letter).toBe("C");
    expect(phase.kind === "active" && phase.workout.prescription.exercises.find((e) => e.exerciseId === ids.rdl)?.weight).toBeGreaterThan(0);
  });

  test("a workout with nothing changed stays as it is, with the newest history, when history lands that prescribes it the same", () => {
    const c = startWorkout(nextSession([sessionA, sessionB], fixturePlan, today()), fixturePlan);
    const phase = withPulledHistory({ kind: "active", history: [sessionB], workout: c }, [sessionA, sessionB]);
    expect(phase.kind === "active" && phase.workout).toBe(c);
    expect(phase.kind === "active" && phase.history).toEqual([sessionA, sessionB]);
  });

  test("a workout with a set logged keeps the session, weights and set it has when history changes its weights", () => {
    const set = { weight: 50, reps: 6, rir: 2 };
    const c = logSet(startWorkout(nextSession([sessionA, sessionB], fixturePlan, today()), fixturePlan), set);
    const phase: Phase = { kind: "active", history: [sessionA, sessionB], workout: c };
    const olderC = session(calendarDate("2026-12-01"), "C", [ex(ids.rdl, same(1, 90, 6, 2))]);
    expect(withPulledHistory(phase, [olderC, sessionA, sessionB])).toBe(phase);
  });

  test("a workout started as A with a set logged keeps the set", () => {
    const set = { weight: 42.5, reps: 8, rir: 2 };
    const stale = logSet(startWorkout(nextSession([], fixturePlan, today()), fixturePlan), set);
    const phase = withPulledHistory({ kind: "active", history: [], workout: stale }, [sessionA, sessionB]);
    expect(phase.kind === "active" && phase.workout.logged).toEqual([set]);
  });
});

describe("Session C on 2026-12-14, with C last done only in the spreadsheet", () => {
  const sessionA = session(calendarDate("2026-12-06"), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
  const sessionB = session(calendarDate("2026-12-13"), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
  const held: ActivePlan = { id: "plan", trainingDays: DEFAULT_WEEK.trainingDays, slotsPerWeek: 3, plan: fixturePlan as ActivePlan["plan"] };
  const lastC: SheetSession = {
    seq: 18,
    date: calendarDate("2026-11-04"),
    letter: "C",
    exercises: [
      {
        exerciseId: ids.rdl,
        name: "RDL",
        sets: [
          { weight: 95, reps: 8 },
          { weight: 100, reps: 6 },
        ],
      },
      { exerciseId: null, name: "Something unmapped", sets: [{ weight: 20, reps: 10 }] },
    ],
  };

  test("Start opens C with the spreadsheet's weight where it has one, an open weight where not, and a set logs", () => {
    const phase = startPhase({ kind: "week", history: [sessionA, sessionB] }, held, { sessions: [lastC], truncated: false });
    if (phase.kind !== "active") throw new Error(`expected a workout, got ${phase.kind}`);
    const { prescription } = phase.workout;
    expect(prescription.letter).toBe("C");
    const weightOf = (id: string) => prescription.exercises.find((e) => e.exerciseId === id)?.weight;
    // Seeded from the spreadsheet (the mode may scale it on a later clock), never left without a weight.
    expect(weightOf(ids.rdl)).toBeGreaterThan(0);
    expect(weightOf(ids.curl)).toBeNull();
    const set = { weight: 100, reps: 6, rir: 2 };
    expect(logSet(phase.workout, set).logged).toEqual([set]);
  });

  test("on 2026-12-14 C prescribes the spreadsheet's heaviest RDL set, 100 kg", () => {
    const c = nextSession([sessionA, sessionB], fixturePlan, calendarDate("2026-12-14"), sheetSeed({ sessions: [lastC], truncated: false }, fixturePlan));
    expect([c.letter, c.mode, c.exercises.map((e) => [e.exerciseId, e.weight])]).toEqual([
      "C",
      "normal",
      [
        [ids.rdl, 100],
        [ids.curl, null],
      ],
    ]);
  });

  test("spreadsheet history that lands after Start reaches a workout with nothing changed, and never one with a set logged", () => {
    const started = startPhase({ kind: "week", history: [sessionA, sessionB] }, held);
    if (started.kind !== "active") throw new Error(`expected a workout, got ${started.kind}`);
    const sheets = { sessions: [lastC], truncated: false };
    const seeded = withSheets(started, sheets);
    expect(seeded.kind === "active" && seeded.workout.prescription.exercises.find((e) => e.exerciseId === ids.rdl)?.weight).toBeGreaterThan(0);
    const logged: Phase = { ...started, workout: logSet(started.workout, { weight: 90, reps: 6, rir: 2 }) };
    expect(withSheets(logged, sheets)).toBe(logged);
  });

  test("spreadsheet weights that land after a pull that kept the workout use the pulled history", () => {
    const started = startPhase({ kind: "week", history: [sessionB] }, held);
    const pulled = withPulledHistory(started, [sessionA, sessionB]);
    const seeded = withSheets(pulled, { sessions: [lastC], truncated: false });
    expect(seeded.kind === "active" && seeded.history).toEqual([sessionA, sessionB]);
    expect(seeded.kind === "active" && seeded.workout.prescription.exercises.find((e) => e.exerciseId === ids.rdl)?.weight).toBeGreaterThan(0);
  });

  test("the spreadsheet never changes which session is next", () => {
    const phase = startPhase({ kind: "week", history: [sessionA] }, held, { sessions: [lastC], truncated: false });
    expect(phase.kind === "active" && phase.workout.prescription.letter).toBe("B");
  });
});

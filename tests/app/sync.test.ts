import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { LoggedSession } from "../../src/engine/types.ts";
import { sessionKey } from "../../src/app/backup.ts";
import { openStore } from "../../src/app/storage.ts";
import type { Auth } from "../../src/app/server.ts";
import type { PageAnswer } from "../../src/app/history-sync.ts";
import { today } from "../../src/app/today.ts";
import { plusDays } from "../../src/plan/week.ts";
import { deliveryOf, syncPending, syncRunner, WAKE_EVERY_MS, type Delivery, type SyncNow, type SyncStatus } from "../../src/app/sync.ts";
import { day, ex, rough, same, session } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";

const a = session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
const b = rough(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
const c = session(day(4), "C", [ex(ids.rdl, same(2, 100, 6, 3))]);

/** `n` sessions that differ in weight, so each has its own key. */
const many = (n: number): LoggedSession[] => Array.from({ length: n }, (_, i) => session(day(i), "A", [ex(ids.bench, same(1, 40 + i, 8, 2))]));

const storeWith = async (history: readonly LoggedSession[], synced: readonly string[] = []) => {
  const store = await openStore(new IDBFactory());
  await store.addSessions(history);
  await store.markSynced(synced);
  return store;
};

/** A server that answers each request with the next of `answers`, then 200, and records every batch it was sent. */
const server = (...answers: Array<number | "network error">) => {
  const sent: (readonly LoggedSession[])[] = [];
  const send = async (sessions: readonly LoggedSession[]): Promise<number> => {
    sent.push(sessions);
    const answer = answers.shift() ?? 200;
    if (answer === "network error") throw new TypeError("Failed to fetch");
    return answer;
  };
  return { sent, send };
};

const keys = (sessions: readonly LoggedSession[]) => new Set(sessions.map(sessionKey));

describe("deliveryOf", () => {
  const cases: ReadonlyArray<readonly [number, Delivery]> = [
    [200, "stored"],
    [409, "stored"],
    [401, "signed-out"],
    [503, "unprovisioned"],
    [400, "refused"],
    [403, "refused"],
    [413, "refused"],
    [415, "refused"],
    [404, "failed"],
    [500, "failed"],
    [502, "failed"],
    [504, "failed"],
    [0, "failed"],
  ];
  test.each(cases)("%p is %p", (status, delivery) => {
    expect(deliveryOf(status)).toBe(delivery);
  });
});

describe("syncPending", () => {
  test("pending sessions go in local order and are marked synced, and a second run sends nothing", async () => {
    const store = await storeWith([a, b, c]);
    const { sent, send } = server();
    expect(await syncPending(store, send)).toEqual({ delivery: "stored", synced: keys([a, b, c]) });
    expect(sent).toEqual([[a, b, c]]);
    expect(await store.loadSyncedKeys()).toEqual(keys([a, b, c]));

    expect(await syncPending(store, send)).toEqual({ delivery: "nothing", synced: keys([a, b, c]) });
    expect(sent).toHaveLength(1);
  });

  test("only the sessions not synced yet are sent", async () => {
    const store = await storeWith([a, b, c], [sessionKey(b)]);
    const { sent, send } = server();
    await syncPending(store, send);
    expect(sent).toEqual([[a, c]]);
  });

  test.each([200, 409])("a reply of %p, duplicates included, counts as stored", async (status) => {
    const store = await storeWith([a, b]);
    expect(await syncPending(store, server(status).send)).toEqual({ delivery: "stored", synced: keys([a, b]) });
    expect(await store.loadSyncedKeys()).toEqual(keys([a, b]));
  });

  test("a server error marks nothing, and the retry sends the same sessions with the same keys", async () => {
    const store = await storeWith([a, b]);
    const { sent, send } = server(500);
    expect(await syncPending(store, send)).toEqual({ delivery: "failed", synced: new Set() });
    expect(await store.loadSyncedKeys()).toEqual(new Set());
    expect(await store.loadHistory()).toEqual([a, b]);

    expect(await syncPending(store, send)).toEqual({ delivery: "stored", synced: keys([a, b]) });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.map(sessionKey)).toEqual(sent[0]!.map(sessionKey));
    expect(await store.loadHistory()).toEqual([a, b]);
  });

  test.each([
    ["network error", "failed"],
    [401, "signed-out"],
    [503, "unprovisioned"],
    [400, "refused"],
  ] as const)("%p is %p and marks nothing", async (answer, delivery) => {
    const store = await storeWith([a, b]);
    expect(await syncPending(store, server(answer).send)).toEqual({ delivery, synced: new Set() });
    expect(await store.loadSyncedKeys()).toEqual(new Set());
    expect(await store.loadHistory()).toEqual([a, b]);
  });

  test("60 pending go in batches of 25 in order, and a failed second batch keeps the first synced", async () => {
    const sixty = many(60);
    const store = await storeWith(sixty);
    const first = server(200, 500);
    expect(await syncPending(store, first.send)).toEqual({ delivery: "failed", synced: keys(sixty.slice(0, 25)) });
    expect(first.sent).toEqual([sixty.slice(0, 25), sixty.slice(25, 50)]);
    expect(await store.loadSyncedKeys()).toEqual(keys(sixty.slice(0, 25)));

    const retry = server();
    expect(await syncPending(store, retry.send)).toEqual({ delivery: "stored", synced: keys(sixty) });
    expect(retry.sent).toEqual([sixty.slice(25, 50), sixty.slice(50)]);
  });

  test("a key marked synced for a session that is not local changes nothing", async () => {
    const store = await storeWith([a], [sessionKey(c)]);
    const { sent, send } = server();
    expect(await syncPending(store, send)).toEqual({ delivery: "stored", synced: keys([c, a]) });
    expect(sent).toEqual([[a]]);
    expect(await store.loadHistory()).toEqual([a]);
  });

  test("an empty history sends nothing", async () => {
    const { sent, send } = server();
    expect(await syncPending(await storeWith([]), send)).toEqual({ delivery: "nothing", synced: new Set() });
    expect(sent).toEqual([]);
  });
});

describe("syncRunner", () => {
  const signedIn = (): Auth => ({ kind: "signed-in" });

  /** A runner over `now`, with a server whose replies can be held until the test releases them. */
  const runner = (now: () => SyncNow) => {
    const sent: (readonly LoggedSession[])[] = [];
    const replies: Array<(status: number) => void> = [];
    let signedOut = 0;
    const send = (sessions: readonly LoggedSession[]) => {
      sent.push(sessions);
      return new Promise<number>((resolve) => replies.push(resolve));
    };
    const run = syncRunner({
      now,
      send,
      fetchPage: async () => ({ status: 200, body: { sessions: [], next: null } }),
      learn: () => undefined,
      pulled: () => undefined,
      sheetsPulled: () => undefined,
      onSignedOut: () => void signedOut++,
      status: () => undefined,
      clock: () => 0,
    });
    const answer = async (status: number) => {
      while (replies.length === 0) await Bun.sleep(1);
      replies.shift()!(status);
    };
    return { run, sent, answer, signedOut: () => signedOut };
  };

  test("a session finished while a run waits on the server is sent once that run ends", async () => {
    const store = await storeWith([a]);
    const sync = runner(() => ({ store, auth: signedIn(), online: true }));
    const first = sync.run();
    while (sync.sent.length === 0) await Bun.sleep(1);
    await store.finishSession(b);
    expect(sync.run()).toBe(first);
    await sync.answer(200);
    await sync.answer(200);
    await first;
    expect(sync.sent).toEqual([[a], [b]]);
    expect(await store.loadSyncedKeys()).toEqual(keys([a, b]));
  });

  test.each<[string, Partial<SyncNow>]>([
    ["signed out", { auth: { kind: "signed-out", registered: true } }],
    ["local", { auth: { kind: "local" } }],
    ["offline", { online: false }],
    ["without a store", { store: null }],
  ])("%s, nothing is sent, and a later trigger still runs", async (_, state) => {
    const store = await storeWith([a]);
    let now: SyncNow = { store, auth: signedIn(), online: true, ...state };
    const sync = runner(() => now);
    await sync.run();
    expect(sync.sent).toEqual([]);
    now = { store, auth: signedIn(), online: true };
    const later = sync.run();
    await sync.answer(200);
    await later;
    expect(sync.sent).toEqual([[a]]);
  });

  test("a 401 signs out once and stops the run", async () => {
    const store = await storeWith([a]);
    const auth = signedIn();
    const sync = runner(() => ({ store, auth, online: true }));
    const run = sync.run();
    await sync.answer(401);
    await run;
    expect(sync.signedOut()).toBe(1);
    expect(sync.sent).toEqual([[a]]);
    expect(await store.loadSyncedKeys()).toEqual(new Set());
  });

  test("a 401 for a sign-in that has since been replaced leaves the new one signed in and sends its sessions", async () => {
    const store = await storeWith([a]);
    let auth = signedIn();
    const sync = runner(() => ({ store, auth, online: true }));
    const run = sync.run();
    while (sync.sent.length === 0) await Bun.sleep(1);
    // Signed out and in again while the old cookie's request was in flight: a new sign-in.
    auth = signedIn();
    await sync.answer(401);
    await sync.answer(200);
    await run;
    expect(sync.signedOut()).toBe(0);
    expect(sync.sent).toEqual([[a], [a]]);
    expect(await store.loadSyncedKeys()).toEqual(keys([a]));
  });

  test("a 401 after the app signed out on its own signs out nothing and sends nothing more", async () => {
    const store = await storeWith([a]);
    let auth = signedIn();
    const sync = runner(() => ({ store, auth, online: true }));
    const run = sync.run();
    while (sync.sent.length === 0) await Bun.sleep(1);
    auth = { kind: "signed-out", registered: true };
    await sync.answer(401);
    await run;
    expect(sync.signedOut()).toBe(0);
    expect(sync.sent).toEqual([[a]]);
  });

  test("a sign-out while the first batch is in flight keeps it marked and does not send the rest", async () => {
    const sessions = many(26);
    const store = await storeWith(sessions);
    let auth: Auth = signedIn();
    const sync = runner(() => ({ store, auth, online: true }));
    const run = sync.run();
    while (sync.sent.length === 0) await Bun.sleep(1);
    auth = { kind: "signed-out", registered: true };
    await sync.answer(200);
    await run;
    expect(sync.signedOut()).toBe(0);
    expect(sync.sent).toEqual([sessions.slice(0, 25)]);
    expect(await store.loadSyncedKeys()).toEqual(keys(sessions.slice(0, 25)));
  });

  test("a trigger queued during a run that then fails in storage still runs", async () => {
    const store = await storeWith([a]);
    let failures = 1;
    const flaky = { ...store, markSynced: (keys: readonly string[]) => (failures-- > 0 ? Promise.reject(new Error("disk")) : store.markSynced(keys)) };
    const sync = runner(() => ({ store: flaky, auth: signedIn(), online: true }));
    const run = sync.run();
    while (sync.sent.length === 0) await Bun.sleep(1);
    await store.finishSession(b);
    void sync.run();
    await sync.answer(200);
    await sync.answer(200);
    await run;
    expect(sync.sent).toEqual([[a], [a, b]]);
    expect(await store.loadSyncedKeys()).toEqual(keys([a, b]));
  });

  test("a storage failure settles the run and the next trigger tries again", async () => {
    const store = await storeWith([a]);
    let broken = true;
    const flaky = { ...store, loadHistory: () => (broken ? Promise.reject(new Error("disk")) : store.loadHistory()) };
    const sync = runner(() => ({ store: flaky, auth: signedIn(), online: true }));
    await sync.run();
    broken = false;
    const next = sync.run();
    await sync.answer(200);
    await next;
    expect(sync.sent).toEqual([[a]]);
  });
});

describe("syncRunner status", () => {
  const signedIn: Auth = { kind: "signed-in" };
  const empty: PageAnswer = { status: 200, body: { sessions: [], next: null } };
  const ok = (complete: boolean, sheets: "loading" | "loaded" | "failed"): SyncStatus => ({ kind: "ok", complete, sheets });
  /** What a first clean run reports: loading, the app's history read with the spreadsheet still loading, then both read. */
  const CLEAN: SyncStatus[] = [{ kind: "loading" }, ok(true, "loading"), ok(true, "loaded")];

  /**
   * A runner whose GET /api/sessions answers with the next of `answers` (then an empty page), and that records each status
   * and request. A run that reads the app's history asks once for it and once for spreadsheet rows.
   */
  const watched = async (answers: Array<PageAnswer | "network error"> = [], now: Partial<SyncNow> = {}, history: readonly LoggedSession[] = []) => {
    const store = await storeWith(history);
    const statuses: SyncStatus[] = [];
    const sent: (readonly LoggedSession[])[] = [];
    let reads = 0;
    let clock = 1_000;
    let signedOut = 0;
    const state = { store, auth: signedIn, online: true, ...now };
    const run = syncRunner({
      now: () => state,
      send: async (batch) => {
        sent.push(batch);
        return 200;
      },
      fetchPage: async () => {
        reads++;
        const answer = answers.shift() ?? empty;
        if (answer === "network error") throw new TypeError("Failed to fetch");
        return answer;
      },
      learn: () => undefined,
      pulled: () => undefined,
      sheetsPulled: () => undefined,
      onSignedOut: () => void signedOut++,
      status: (s) => void statuses.push(s),
      clock: () => clock,
    });
    return {
      run,
      store,
      state,
      statuses,
      sent,
      reads: () => reads,
      signedOut: () => signedOut,
      tick: (ms: number) => {
        clock += ms;
      },
    };
  };

  const page = (sessions: unknown[], next: number | null = null): PageAnswer => ({ status: 200, body: { sessions, next } });
  const first = { seq: 1, source: "sync", key: JSON.parse(sessionKey(b)) };
  const ahead = () => ({ seq: 2, source: "sync", key: JSON.parse(sessionKey({ ...a, date: plusDays(today(), 1) })) });

  test("loading, then the app's history, then the spreadsheet's", async () => {
    const sync = await watched();
    await sync.run();
    expect(sync.statuses).toEqual(CLEAN);
    expect(sync.reads()).toBe(2);
  });

  test("a read after an ok one keeps saying ok, and reports nothing new", async () => {
    const sync = await watched();
    await sync.run();
    await sync.run();
    expect(sync.statuses).toEqual(CLEAN);
    expect(sync.reads()).toBe(4);
  });

  test("a read that fails after its first page is failed, and reads no spreadsheet rows", async () => {
    const sync = await watched([page([first], 1), "network error"]);
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, { kind: "failed" }]);
    expect(sync.reads()).toBe(2);
  });

  test("a held read is ok but not complete, and never up to date; one that then reaches the end is complete", async () => {
    const sync = await watched([page([first, ahead()]), empty, page([first]), empty]);
    await sync.run();
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, ok(false, "loading"), ok(false, "loaded"), ok(true, "loaded")]);
  });

  test("a failed request for spreadsheet rows fails only the spreadsheet part: the history is read and the workout is sent", async () => {
    const sync = await watched([empty, "network error"], {}, [c]);
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, ok(true, "loading"), ok(true, "failed")]);
    expect(sync.sent).toEqual([[c]]);
    expect(await sync.store.loadSyncedKeys()).toEqual(keys([c]));
  });

  test("storage that refuses spreadsheet sessions, as when it is full, still lets the workout be read and sent", async () => {
    const sync = await watched([empty, page([{ seq: 1, source: "import_xlsx", key: null, sheet: { date: c.date, letter: null, exercises: [] } }])], {}, [c]);
    sync.store.addSheets = async () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, ok(true, "loading"), ok(true, "failed")]);
    expect(sync.sent).toEqual([[c]]);
    expect(await sync.store.loadHistory()).toEqual([c]);
  });

  test("a spreadsheet row that does not read fails only the spreadsheet part: wakes stay quiet, and Retry reads again", async () => {
    const bare = { seq: 1, source: "import_xlsx", key: null };
    const sync = await watched([page([bare]), page([bare]), page([bare]), page([bare])], {}, [c]);
    await sync.run();
    expect(sync.statuses.at(-1)).toEqual(ok(true, "failed"));
    expect(sync.sent).toEqual([[c]]);
    await sync.run("wake");
    expect(sync.reads()).toBe(2);
    await sync.run();
    expect(sync.reads()).toBe(4);
  });

  test("a wake during a run that fails reads once more; during a clean run it reads nothing more", async () => {
    const failing = await watched(["network error", "network error"]);
    const run = failing.run();
    void failing.run("wake");
    void failing.run("wake");
    await run;
    expect(failing.reads()).toBe(2);

    const clean = await watched();
    const cleanRun = clean.run();
    void clean.run("wake");
    await cleanRun;
    expect(clean.reads()).toBe(2);
  });

  test("a 401 is signed out, and signs out", async () => {
    const sync = await watched([{ status: 401, body: undefined }]);
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, { kind: "signed-out" }]);
    expect(sync.signedOut()).toBe(1);
  });

  test("a 401 for spreadsheet rows signs out too", async () => {
    const sync = await watched([empty, { status: 401, body: undefined }]);
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, ok(true, "loading"), { kind: "signed-out" }]);
    expect(sync.signedOut()).toBe(1);
  });

  test.each<[string, PageAnswer | "network error"]>([
    ["no answer", "network error"],
    ["a 500", { status: 500, body: undefined }],
    ["a body that is not a page", { status: 200, body: "<html>" }],
  ])("%s is failed, and the next run loads again", async (_, answer) => {
    const sync = await watched([answer]);
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "loading" }, { kind: "failed" }]);
    await sync.run();
    expect(sync.statuses.slice(2)).toEqual(CLEAN);
  });

  test("offline, no read starts and the status says so", async () => {
    const sync = await watched([], { online: false });
    await sync.run();
    expect(sync.statuses).toEqual([{ kind: "offline" }]);
    expect(sync.reads()).toBe(0);
  });

  test.each<[string, Partial<SyncNow>]>([
    ["signed out", { auth: { kind: "signed-out", registered: true } }],
    ["local", { auth: { kind: "local" } }],
    ["without a store", { store: null }],
  ])("%s, the status stays as it was", async (_, now) => {
    const sync = await watched([], now);
    await sync.run();
    expect(sync.statuses).toEqual([]);
  });

  test("a wake within WAKE_EVERY_MS of a clean run starts no run; after it, or any other trigger, does", async () => {
    const sync = await watched();
    await sync.run();
    sync.tick(WAKE_EVERY_MS - 1);
    await sync.run("wake");
    expect(sync.reads()).toBe(2);
    await sync.run();
    expect(sync.reads()).toBe(4);
    sync.tick(WAKE_EVERY_MS);
    await sync.run("wake");
    expect(sync.reads()).toBe(6);
  });

  test("a wake right after a run whose send failed runs again", async () => {
    const store = await storeWith([a]);
    let clock = 0;
    let reads = 0;
    const answers = [500, 200];
    const run = syncRunner({
      now: () => ({ store, auth: signedIn, online: true }),
      send: async () => answers.shift()!,
      fetchPage: async () => {
        reads++;
        return empty;
      },
      learn: () => undefined,
      pulled: () => undefined,
      sheetsPulled: () => undefined,
      onSignedOut: () => undefined,
      status: () => undefined,
      clock: () => clock,
    });
    await run();
    await run("wake");
    expect(reads).toBe(4);
    expect(await store.loadSyncedKeys()).toEqual(keys([a]));
    clock += 1;
    await run("wake");
    expect(reads).toBe(4);
  });

  test("a wake right after a failed read reads again", async () => {
    const sync = await watched(["network error"]);
    await sync.run();
    await sync.run("wake");
    expect(sync.reads()).toBe(3);
    expect(sync.statuses.at(-1)).toEqual(ok(true, "loaded"));
  });

  test("a wake before any read reads", async () => {
    const sync = await watched();
    await sync.run("wake");
    expect(sync.reads()).toBe(2);
  });
});

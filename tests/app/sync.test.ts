import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { LoggedSession } from "../../src/engine/types.ts";
import { sessionKey } from "../../src/app/backup.ts";
import { openStore } from "../../src/app/storage.ts";
import { deliveryOf, syncPending, type Delivery } from "../../src/app/sync.ts";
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

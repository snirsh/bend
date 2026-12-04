import { describe, expect, test } from "bun:test";
import { sessionKey } from "../../src/app/backup.ts";
import { pendingSessions } from "../../src/app/outbox.ts";
import { day, ex, rough, same, session } from "../fixtures/history.ts";
import { ids } from "../fixtures/plan.ts";

const a = session(day(0), "A", [ex(ids.bench, same(3, 60, 8, 2))]);
const b = rough(day(2), "B", [ex(ids.squat, same(3, 80, 8, 2))]);
const c = session(day(4), "C", [ex(ids.rdl, same(2, 100, 6, 3))]);
const local = [a, b, c];

describe("pendingSessions", () => {
  test("with nothing synced, every local session is pending in local order", () => {
    expect(pendingSessions(local, new Set())).toEqual([a, b, c]);
  });

  test("synced sessions drop out and the rest keep their order", () => {
    expect(pendingSessions(local, new Set([sessionKey(b)]))).toEqual([a, c]);
    expect(pendingSessions(local, new Set(local.map(sessionKey)))).toEqual([]);
  });

  test("a session logged twice is pending once", () => {
    expect(pendingSessions([a, b, { ...a }], new Set())).toEqual([a, b]);
  });

  test("a synced key matches the same session written with its fields in another order", () => {
    const reordered = { tags: a.tags, exercises: a.exercises, letter: a.letter, date: a.date };
    expect(pendingSessions([reordered, b], new Set([sessionKey(a)]))).toEqual([b]);
  });

  test("keys of sessions that are not local change nothing", () => {
    expect(pendingSessions([a], new Set([sessionKey(c), "not a key"]))).toEqual([a]);
  });
});

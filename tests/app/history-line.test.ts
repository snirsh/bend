import { describe, expect, test } from "bun:test";
import { historyLine } from "../../src/app/history-line.ts";
import type { Auth } from "../../src/app/server.ts";
import type { SyncStatus } from "../../src/app/sync.ts";

const signedIn: Auth = { kind: "signed-in" };
const ok = (complete: boolean, sheets: "loading" | "loaded" | "failed" = "loaded"): SyncStatus => ({ kind: "ok", complete, sheets });

describe("historyLine", () => {
  test("a read that reached the server's last session says the empty history is up to date", () => {
    expect(historyLine(signedIn, ok(true), 0, 0)).toEqual({ text: "No sessions yet. Your history is up to date." });
  });

  test("a read held for a session dated ahead never says up to date", () => {
    expect(historyLine(signedIn, ok(false), 0, 0)).toEqual({ text: "No sessions yet." });
    expect(historyLine(signedIn, ok(false), 3, 0)).toEqual({ text: "3 sessions" });
  });

  test("spreadsheet sessions still loading, or that could not load, are said apart, with Retry for the second", () => {
    expect(historyLine(signedIn, ok(true, "loading"), 3, 0)).toEqual({ text: "3 sessions. Loading spreadsheet history…" });
    expect(historyLine(signedIn, ok(true, "failed"), 3, 1)).toEqual({
      text: "3 sessions · 1 from your spreadsheet. Spreadsheet history couldn’t load.",
      action: "retry",
    });
    expect(historyLine(signedIn, ok(true, "failed"), 0, 0)).toEqual({ text: "No sessions yet. Spreadsheet history couldn’t load.", action: "retry" });
    expect(historyLine(signedIn, ok(true, "loading"), 0, 0)).toEqual({ text: "No sessions yet. Loading spreadsheet history…" });
  });

  test("a loaded history counts its sessions and how many came from the spreadsheet", () => {
    expect(historyLine(signedIn, ok(true), 19, 18)).toEqual({ text: "19 sessions · 18 from your spreadsheet" });
    expect(historyLine(signedIn, ok(true), 1, 0)).toEqual({ text: "1 session" });
  });

  test.each<[string, Auth, SyncStatus, ReturnType<typeof historyLine>]>([
    ["checking", { kind: "checking" }, { kind: "idle" }, { text: "Loading your history…" }],
    ["signed in, before any read", signedIn, { kind: "idle" }, { text: "Loading your history…" }],
    ["signed in, loading", signedIn, { kind: "loading" }, { text: "Loading your history…" }],
    ["signed in, after a 401 while a new sign-in reads", signedIn, { kind: "signed-out" }, { text: "Loading your history…" }],
    ["failed", signedIn, { kind: "failed" }, { text: "Couldn’t load your history.", action: "retry" }],
    ["offline", signedIn, { kind: "offline" }, { text: "Offline. Showing what’s on this device." }],
    ["signed out", { kind: "signed-out", registered: true }, ok(true), { text: "Signed out. Sign in to load your history.", action: "sign-in" }],
    ["local, with no server", { kind: "local" }, { kind: "idle" }, { text: "0 sessions on this device" }],
  ])("%s", (_, auth, status, line) => {
    expect(historyLine(auth, status, 0, 0)).toEqual(line);
  });
});
